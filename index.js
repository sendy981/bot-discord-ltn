require('dotenv').config();
const fs = require('fs');
const dns = require('dns');
const net = require('net');
const crypto = require('crypto');

if (typeof dns.setDefaultResultOrder === 'function') {
    dns.setDefaultResultOrder('ipv4first');
}
if (typeof net.setDefaultAutoSelectFamilyAttemptTimeout === 'function') {
    net.setDefaultAutoSelectFamilyAttemptTimeout(500);
}

let UndiciAgent = null;
let setGlobalDispatcher = null;
try {
    ({ Agent: UndiciAgent, setGlobalDispatcher } = require('undici'));
} catch {
    UndiciAgent = null;
    setGlobalDispatcher = null;
}

const discordRestAgent = UndiciAgent
    ? new UndiciAgent({
        connect: {
            timeout: 30_000,
            family: 4,
            autoSelectFamily: false
        },
        keepAliveTimeout: 30_000,
        keepAliveMaxTimeout: 60_000,
        connections: 64
    })
    : null;

if (discordRestAgent && typeof setGlobalDispatcher === 'function') {
    setGlobalDispatcher(discordRestAgent);
}

const {
    Client,
    Options,
    Sweepers,
    GatewayIntentBits,
    PermissionsBitField,
    ActivityType,
    ChannelType,
    ThreadAutoArchiveDuration,
    Collection,
    SlashCommandBuilder,
    EmbedBuilder,
    AttachmentBuilder,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    StringSelectMenuBuilder,
    StringSelectMenuOptionBuilder,
    UserSelectMenuBuilder,
    RoleSelectMenuBuilder,
    ModalBuilder,
    LabelBuilder,
    FileUploadBuilder,
    TextInputBuilder,
    TextInputStyle,
    ContainerBuilder,
    TextDisplayBuilder,
    MediaGalleryBuilder,
    MediaGalleryItemBuilder,
    SeparatorBuilder,
    SeparatorSpacingSize,
    MessageFlags
} = require('discord.js');
const { createCanvas, loadImage } = require('@napi-rs/canvas');
const { buatGambarWelcome } = require('./welcome-image');
const { buatGambarMines } = require('./mines-image');
const {
    AudioPlayerStatus,
    NoSubscriberBehavior,
    StreamType,
    VoiceConnectionStatus,
    createAudioPlayer,
    createAudioResource,
    entersState,
    joinVoiceChannel,
    getVoiceConnection
} = require('@discordjs/voice');
const playDl = require('play-dl');

// ==========================================
// PENGATURAN BOT DISCORD & RESILIENCE JARINGAN
// ==========================================
const NETWORK_ERROR_CODES = new Set([
    'UND_ERR_CONNECT_TIMEOUT',
    'UND_ERR_HEADERS_TIMEOUT',
    'UND_ERR_BODY_TIMEOUT',
    'UND_ERR_SOCKET',
    'UND_ERR_CLOSED',
    'ETIMEDOUT',
    'ECONNRESET',
    'ECONNREFUSED',
    'EAI_AGAIN',
    'ENOTFOUND',
    'EPIPE',
    'EHOSTUNREACH',
    'ENETUNREACH'
]);

function apakahErrorJaringanSementara(error, seen = new Set()) {
    if (!error || typeof error !== 'object' || seen.has(error)) return false;
    seen.add(error);
    if (NETWORK_ERROR_CODES.has(error.code) || NETWORK_ERROR_CODES.has(error.errno)) return true;
    if (error.name === 'ConnectTimeoutError' || error.name === 'HeadersTimeoutError' || error.name === 'BodyTimeoutError') return true;
    const pesan = typeof error.message === 'string' ? error.message : '';
    if (/Connect Timeout Error|UND_ERR_CONNECT_TIMEOUT|ETIMEDOUT|ECONNRESET|socket hang up/i.test(pesan)) return true;
    if (error.cause && apakahErrorJaringanSementara(error.cause, seen)) return true;
    if (Array.isArray(error.errors) && error.errors.some(err => apakahErrorJaringanSementara(err, seen))) return true;
    return false;
}

function apakahErrorInteraksiKedaluwarsa(error) {
    return error?.code === 10062 || error?.code === 10008 || error?.code === 40060;
}

async function kirimDenganRetry(fn, { maxAttempts = 3, baseDelayMs = 800, label = 'Discord API' } = {}) {
    let terakhirError;
    for (let percobaan = 1; percobaan <= maxAttempts; percobaan++) {
        try {
            return await fn();
        } catch (error) {
            terakhirError = error;
            if (!apakahErrorJaringanSementara(error) || percobaan >= maxAttempts) {
                throw error;
            }
            const tungguMs = baseDelayMs * (2 ** (percobaan - 1)) + Math.floor(Math.random() * 250);
            console.warn(`⚠️ ${label} timeout/jaringan sementara (${error.code || error.message}). Retry ${percobaan}/${maxAttempts - 1} dalam ${tungguMs}ms...`);
            await new Promise(resolve => setTimeout(resolve, tungguMs));
        }
    }
    throw terakhirError;
}

async function balasInteraksiAman(interaction, payload) {
    if (!interaction || typeof interaction.reply !== 'function') return null;
    try {
        if (interaction.deferred || interaction.replied) {
            if (typeof interaction.editReply === 'function') {
                return await interaction.editReply(payload);
            }
            return await interaction.followUp({ ...payload, ephemeral: payload?.ephemeral ?? true });
        }
        return await interaction.reply(payload);
    } catch (error) {
        if (apakahErrorInteraksiKedaluwarsa(error)) return null;
        if ((interaction.deferred || interaction.replied) && typeof interaction.followUp === 'function') {
            try {
                return await interaction.followUp({ ...payload, ephemeral: true });
            } catch (followError) {
                if (!apakahErrorInteraksiKedaluwarsa(followError)) {
                    console.error('Gagal mengirim followUp interaksi:', followError);
                }
                return null;
            }
        }
        console.error('Gagal membalas interaksi:', error);
        return null;
    }
}

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.GuildVoiceStates,
        GatewayIntentBits.GuildMembers
    ],
    ...(Options?.cacheWithLimits ? {
        makeCache: Options.cacheWithLimits({
            MessageManager: 25,
            ReactionManager: 0,
            GuildInviteManager: 0,
            GuildScheduledEventManager: 0,
            StageInstanceManager: 0
        })
    } : {}),
    sweepers: {
        messages: {
            interval: 300,
            lifetime: 900
        },
        ...(Sweepers?.archivedThreadSweepFilter ? {
            threads: {
                interval: 1800,
                filter: Sweepers.archivedThreadSweepFilter(3600)
            }
        } : {})
    },
    rest: {
        timeout: 30_000,
        retries: 3,
        ...(discordRestAgent ? { agent: discordRestAgent } : {})
    }
});

client.on('error', error => {
    console.error('❌ Discord Client Error:', error);
});
client.on('shardError', (error, shardId) => {
    console.error(`❌ Discord Shard ${shardId} Error:`, error);
});
client.on('warn', info => {
    console.warn('⚠️ Discord Client Warn:', info);
});
if (client.rest && typeof client.rest.on === 'function') {
    client.rest.on('rateLimited', info => {
        console.warn(`⏳ Discord REST Rate Limit: ${info.route || 'unknown'} (${info.timeToReset || 0}ms)`);
    });
}

const PREFIX = 'ltn ';
const THEME_COLOR = '#fd4ddf';
const SUCCESS_COLOR = '#2ecc71';
const ERROR_COLOR = '#e74c3c';
const BOT_OWNER_ID = '781779621682610178';
const MINES_MAX_PAYOUT_MULTIPLIER = 120;
const ALIAS_GAME = Object.freeze({ s: 'slot', sl: 'slot', mn: 'mines', gb: 'gamble' });
const SLOT_SYMBOLS = Object.freeze(['🐺', '🐰', '🦊', '🐼', '🐉']);
const COOLDOWN_MINI_GAME = 5000;
const MAX_MUSIC_QUEUE = 50;
const MAX_PLAYLIST_TRACKS = 20;
const TICKET_TYPE_LABELS = Object.freeze({ report: 'Laporan', update: 'Ide Update', other: 'Lainnya' });
const PATH_FILTER = './bad_words.json';
const PATH_UANG = './uang.json';
const PATH_OWO_STATE = './owo_state.json';
const PATH_MOD_LOG = './mod_log.json';
const PATH_ADMIN_LOGS = './admin_logs.json';
const PATH_ADMIN_SCHEDULES = './admin_schedules.json';
const PATH_ADMIN_BACKUPS = './admin_backups.json';
const COOLDOWN_HARIAN = 24 * 60 * 60 * 1000;
const COOLDOWN_WORK = 60 * 1000;
const COOLDOWN_MENTION_BOT = 5 * 1000;
const COOLDOWN_AFK_NOTIF = 15 * 1000;
const MAX_ACTIVE_REMINDERS_PER_USER = 10;
const giveawayTimers = new Map();
const activeWorkShifts = new Map();
const mentionBotCooldowns = new Map();
const afkNotifCooldowns = new Map();
const reminderTimers = new Map();
let memoryMaintenanceInterval = null;
let voiceXpInterval = null;
const formatUang = jumlah => new Intl.NumberFormat('id-ID').format(jumlah);
const saldoTidakTerbatas = userId => userId === BOT_OWNER_ID;
const tampilkanSaldo = (userId, saldo) => saldoTidakTerbatas(userId) ? '♾️ Unlimited' : `${formatUang(saldo)} koin`;
function kurangiSaldo(uangData, userId, jumlah) {
    if (!saldoTidakTerbatas(userId)) uangData[userId] -= jumlah;
}
function tambahSaldo(uangData, userId, jumlah) {
    if (!saldoTidakTerbatas(userId)) uangData[userId] += jumlah;
}
function cukupSaldo(uangData, userId, jumlah) {
    return saldoTidakTerbatas(userId) || uangData[userId] >= jumlah;
}
const jeda = durasi => new Promise(resolve => setTimeout(resolve, durasi));
const musicQueues = new Map();
const monitoredVoiceConnections = new WeakSet();
const MUSIC_COMMANDS = new Set(['play', 'pause', 'resume', 'skip', 'stop', 'queue', 'shuffle', 'fav', 'favorit', 'volume', 'loop', 'autoplay', 'panel']);
let youtubeClientPromise;

async function ambilClientYouTube() {
    if (!youtubeClientPromise) {
        youtubeClientPromise = import('@distube/ytdl-core')
            .then(({ Ytdl }) => new Ytdl({ country: 'ID' }))
            .catch(error => {
                youtubeClientPromise = null;
                if (error.code === 'ERR_MODULE_NOT_FOUND') {
                    throw new Error(
                        'Modul @distube/ytdl-core tidak ditemukan di server. Unggah package.json dan package-lock.json terbaru, lalu jalankan `npm install` di folder bot sebelum restart.',
                        { cause: error }
                    );
                }
                throw error;
            });
    }
    return youtubeClientPromise;
}

if (!fs.existsSync(PATH_UANG)) fs.writeFileSync(PATH_UANG, JSON.stringify({}));
const economyData = JSON.parse(fs.readFileSync(PATH_UANG, 'utf8'));
if (!economyData || typeof economyData !== 'object' || Array.isArray(economyData)) {
    throw new Error('Isi uang.json harus berupa objek saldo pengguna.');
}
if (!economyData.servers || typeof economyData.servers !== 'object' || Array.isArray(economyData.servers)) {
    const saldoLama = Object.fromEntries(
        Object.entries(economyData).filter(([id, saldo]) => /^\d{17,20}$/.test(id) && Number.isSafeInteger(saldo) && saldo >= 0)
    );
    for (const key of Object.keys(economyData)) delete economyData[key];
    economyData.servers = {};
    economyData.legacyBalances = saldoLama;
}

if (!fs.existsSync(PATH_OWO_STATE)) fs.writeFileSync(PATH_OWO_STATE, JSON.stringify({}));
const owoState = JSON.parse(fs.readFileSync(PATH_OWO_STATE, 'utf8'));
if (!owoState || typeof owoState !== 'object' || Array.isArray(owoState)) {
    throw new Error('Isi owo_state.json harus berupa objek data pengguna.');
}
if (!owoState.servers || typeof owoState.servers !== 'object' || Array.isArray(owoState.servers)) {
    const dataLama = Object.fromEntries(
        Object.entries(owoState).filter(([id, data]) => /^\d{17,20}$/.test(id) && data && typeof data === 'object')
    );
    for (const key of Object.keys(owoState)) delete owoState[key];
    owoState.servers = {};
    owoState.legacyUsers = dataLama;
}

if (!fs.existsSync(PATH_MOD_LOG)) fs.writeFileSync(PATH_MOD_LOG, JSON.stringify({}));
const modLogConfig = JSON.parse(fs.readFileSync(PATH_MOD_LOG, 'utf8'));
if (!modLogConfig || typeof modLogConfig !== 'object' || Array.isArray(modLogConfig)) {
    throw new Error('Isi mod_log.json harus berupa objek pengaturan log moderasi.');
}

function muatObjekJson(path, deskripsi) {
    if (!fs.existsSync(path)) fs.writeFileSync(path, JSON.stringify({}, null, 2));
    const data = JSON.parse(fs.readFileSync(path, 'utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw new Error(`Isi ${path} harus berupa objek ${deskripsi}.`);
    }
    return data;
}

const adminLogs = muatObjekJson(PATH_ADMIN_LOGS, 'log moderasi');
const adminSchedules = muatObjekJson(PATH_ADMIN_SCHEDULES, 'jadwal pengumuman');
const adminBackups = muatObjekJson(PATH_ADMIN_BACKUPS, 'backup konfigurasi');
const scheduleTimers = new Map();

const jsonStoreRegistry = new Map();

function daftarkanJsonStore(filePath, getData, { debounceMs = 1500, pretty = false } = {}) {
    const store = {
        path: filePath,
        getData,
        debounceMs,
        pretty,
        dirty: false,
        timer: null,
        writing: false,
        pendingAgain: false
    };
    jsonStoreRegistry.set(filePath, store);
    return store;
}

async function flushStoreAsync(store) {
    if (!store) return;
    if (store.timer) {
        clearTimeout(store.timer);
        store.timer = null;
    }
    if (store.writing) {
        store.pendingAgain = true;
        return;
    }
    if (!store.dirty && !store.pendingAgain) return;
    store.writing = true;
    store.dirty = false;
    store.pendingAgain = false;
    const tmpPath = `${store.path}.tmp`;
    try {
        const serialized = store.pretty
            ? JSON.stringify(store.getData(), null, 2)
            : JSON.stringify(store.getData());
        await fs.promises.writeFile(tmpPath, serialized, 'utf8');
        await fs.promises.rename(tmpPath, store.path);
    } catch (error) {
        console.error(`Gagal menyimpan ${store.path} secara async:`, error);
        store.dirty = true;
    } finally {
        store.writing = false;
        if (store.dirty || store.pendingAgain) {
            jadwalkanSimpanJson(store.path);
        }
    }
}

function jadwalkanSimpanJson(filePath) {
    const store = jsonStoreRegistry.get(filePath);
    if (!store) return;
    store.dirty = true;
    if (store.timer) return;
    store.timer = setTimeout(() => {
        store.timer = null;
        void flushStoreAsync(store);
    }, store.debounceMs);
    if (typeof store.timer.unref === 'function') store.timer.unref();
}

function flushSemuaDataSinkron() {
    for (const store of jsonStoreRegistry.values()) {
        if (store.timer) {
            clearTimeout(store.timer);
            store.timer = null;
        }
        if (!store.dirty && !store.pendingAgain) continue;
        const tmpPath = `${store.path}.tmp`;
        try {
            const serialized = store.pretty
                ? JSON.stringify(store.getData(), null, 2)
                : JSON.stringify(store.getData());
            fs.writeFileSync(tmpPath, serialized, 'utf8');
            fs.renameSync(tmpPath, store.path);
            store.dirty = false;
            store.pendingAgain = false;
        } catch (error) {
            console.error(`Gagal flush sinkron ${store.path}:`, error);
        }
    }
}

daftarkanJsonStore(PATH_UANG, () => economyData, { debounceMs: 1500, pretty: false });
daftarkanJsonStore(PATH_OWO_STATE, () => owoState, { debounceMs: 1500, pretty: false });
daftarkanJsonStore(PATH_MOD_LOG, () => modLogConfig, { debounceMs: 1000, pretty: true });
daftarkanJsonStore(PATH_ADMIN_LOGS, () => adminLogs, { debounceMs: 2000, pretty: false });
daftarkanJsonStore(PATH_ADMIN_SCHEDULES, () => adminSchedules, { debounceMs: 1000, pretty: true });
daftarkanJsonStore(PATH_ADMIN_BACKUPS, () => adminBackups, { debounceMs: 2000, pretty: false });

function simpanUang() {
    jadwalkanSimpanJson(PATH_UANG);
}

function simpanOwoState() {
    jadwalkanSimpanJson(PATH_OWO_STATE);
}

function simpanModLog() {
    jadwalkanSimpanJson(PATH_MOD_LOG);
}

function simpanAdminLogs() {
    jadwalkanSimpanJson(PATH_ADMIN_LOGS);
}

function simpanAdminSchedules() {
    jadwalkanSimpanJson(PATH_ADMIN_SCHEDULES);
}

function simpanAdminBackups() {
    jadwalkanSimpanJson(PATH_ADMIN_BACKUPS);
}

function ambilDataServer(guildId) {
    if (!economyData.servers[guildId]) economyData.servers[guildId] = {};
    if (!owoState.servers[guildId]) owoState.servers[guildId] = { users: {}, settings: {}, filter: { words: [], ignoredChannels: [], ignoredRoles: [] } };
    const server = owoState.servers[guildId];
    if (!server.users || typeof server.users !== 'object' || Array.isArray(server.users)) server.users = {};
    if (!server.settings || typeof server.settings !== 'object' || Array.isArray(server.settings)) server.settings = {};
    if (!server.filter || typeof server.filter !== 'object' || Array.isArray(server.filter)) server.filter = {};
    if (!Array.isArray(server.filter.words)) server.filter.words = [];
    if (!Array.isArray(server.filter.ignoredChannels)) server.filter.ignoredChannels = [];
    if (!Array.isArray(server.filter.ignoredRoles)) server.filter.ignoredRoles = [];
    if (!server.voice || typeof server.voice !== 'object' || Array.isArray(server.voice)) server.voice = {};
    if (!server.voice.rooms || typeof server.voice.rooms !== 'object' || Array.isArray(server.voice.rooms)) server.voice.rooms = {};
    if (Object.prototype.hasOwnProperty.call(server.voice, 'connection')) {
        delete server.voice.connection;
        simpanOwoState();
    }
    if (!server.settings || typeof server.settings !== 'object' || Array.isArray(server.settings)) server.settings = {};
    if (!Number.isSafeInteger(server.settings.dailyReward) || server.settings.dailyReward < 0) server.settings.dailyReward = 1000;
    if (!Number.isSafeInteger(server.settings.startingBalance) || server.settings.startingBalance < 0) server.settings.startingBalance = 500;
    if (!server.settings.levelRoles || typeof server.settings.levelRoles !== 'object' || Array.isArray(server.settings.levelRoles)) {
        server.settings.levelRoles = {};
    }
    if (!server.giveaways || typeof server.giveaways !== 'object' || Array.isArray(server.giveaways)) {
        server.giveaways = {};
    }
    if (!server.confessions || typeof server.confessions !== 'object' || Array.isArray(server.confessions)) server.confessions = {};
    if (typeof server.confessions.channelId !== 'string') server.confessions.channelId = null;
    if (typeof server.confessions.panelMessageId !== 'string') server.confessions.panelMessageId = null;
    if (!Number.isSafeInteger(server.confessions.counter) || server.confessions.counter < 0) server.confessions.counter = 0;
    if (!server.confessions.entries || typeof server.confessions.entries !== 'object' || Array.isArray(server.confessions.entries)) {
        server.confessions.entries = {};
    }
    const saldoLegacy = economyData.legacyBalances;
    if (saldoLegacy && typeof saldoLegacy === 'object') {
        Object.assign(economyData.servers[guildId], saldoLegacy);
        delete economyData.legacyBalances;
        simpanUang();
    }
    const userLegacy = owoState.legacyUsers;
    if (userLegacy && typeof userLegacy === 'object') {
        Object.assign(server.users, userLegacy);
        delete owoState.legacyUsers;
        simpanOwoState();
    }
    return server;
}

const voiceCreationLocks = new Set();

const voicePanelActions = [
    ['name', 'NAME', '🏷️'],
    ['limit', 'LIMIT', '👥'],
    ['lock', 'LOCK', '🔒'],
    ['trust', 'TRUST', '🟢'],
    ['untrust', 'UNTRUST', '🎙️'],
    ['invite', 'INVITE', '📞'],
    ['kick', 'KICK', '📵'],
    ['block', 'BLOCK', '🚫'],
    ['unblock', 'UNBLOCK', '🔓'],
    ['info', 'INFO', 'ℹ️'],
    ['log', 'LOG', '🗒️'],
    ['claim', 'CLAIM', '👑'],
    ['transfer', 'TRANSFER', '🔁'],
    ['reset', 'RESET', '⚙️'],
    ['delete', 'DELETE', '🗑️'],
    ['preset', 'PRESET', '🎛️']
];

const VOICE_ROOM_PRESETS = Object.freeze({
    gaming: { id: 'gaming', label: 'Gaming Squad', emoji: '🎮', prefix: '🎮 Gaming', limit: 5, locked: false, bitrate: 64000, deskripsi: 'Batas 5 orang, terbuka untuk squad' },
    chill: { id: 'chill', label: 'Chill & Musik', emoji: '🎵', prefix: '🎵 Chill', limit: 10, locked: false, bitrate: 96000, deskripsi: 'Batas 10 orang, audio jernih, terbuka' },
    focus: { id: 'focus', label: 'Belajar / Fokus', emoji: '📚', prefix: '📚 Fokus', limit: 4, locked: true, bitrate: 64000, deskripsi: 'Batas 4 orang, terkunci (invite/trust)' },
    duo: { id: 'duo', label: 'Duo Privat', emoji: '🫶', prefix: '🫶 Duo', limit: 2, locked: true, bitrate: 64000, deskripsi: 'Batas 2 orang, terkunci untuk berdua' }
});

function buatBarisTombolPanelVoice(customId) {
    const rows = [];
    for (let index = 0; index < voicePanelActions.length; index += 5) {
        rows.push(new ActionRowBuilder().addComponents(
            ...voicePanelActions.slice(index, index + 5).map(([action, label, emoji]) =>
                new ButtonBuilder()
                    .setCustomId(customId(action))
                    .setLabel(label)
                    .setEmoji(emoji)
                    .setStyle(action === 'delete' ? ButtonStyle.Danger : action === 'preset' ? ButtonStyle.Primary : ButtonStyle.Secondary)
            )
        ));
    }
    return rows;
}

function buatMenuPresetVoice(roomId, ownerId) {
    return new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
            .setCustomId(`tempvoice-preset:${roomId}:${ownerId}`)
            .setPlaceholder('Pilih preset konfigurasi voice room...')
            .addOptions(Object.values(VOICE_ROOM_PRESETS).map(preset => ({
                label: preset.label,
                value: preset.id,
                description: preset.deskripsi,
                emoji: preset.emoji
            })))
    );
}

function buatPanelVoice(room, ownerId) {
    const embed = new EmbedBuilder()
        .setColor(THEME_COLOR)
        .setTitle('Voice Control Interface')
        .setDescription('Kelola voice sementara Anda menggunakan tombol di bawah ini.\n' +
            `Channel: **${room.name}** • Pemilik: <@${ownerId}>\n` +
            'Gunakan **🎛️ PRESET** untuk mode cepat (Gaming, Chill, Fokus, Duo) atau cari anggota lewat menu Discord.');
    return {
        embeds: [embed],
        components: buatBarisTombolPanelVoice(action => `tempvoice:${action}:${room.id}`)
    };
}

function buatPanelVoiceBersama(guildId) {
    const embed = new EmbedBuilder()
        .setColor(THEME_COLOR)
        .setTitle('Voice Control Interface')
        .setDescription('Kelola voice sementara Anda menggunakan tombol di bawah ini.');
    return {
        embeds: [embed],
        components: buatBarisTombolPanelVoice(action => `tempvoice-shared:${action}:${guildId}`)
    };
}

function buatMenuPilihAnggotaVoice(action, roomId, ownerId) {
    const labels = {
        trust: 'Pilih anggota untuk diberi akses',
        untrust: 'Pilih anggota untuk mencabut akses',
        invite: 'Pilih anggota untuk diundang',
        kick: 'Pilih anggota yang akan dikeluarkan',
        block: 'Pilih anggota yang akan diblokir',
        unblock: 'Pilih anggota untuk membuka blokir',
        transfer: 'Pilih pemilik voice yang baru'
    };
    const menu = new UserSelectMenuBuilder()
        .setCustomId(`tempvoice-user:${action}:${roomId}:${ownerId}`)
        .setPlaceholder(labels[action] || 'Cari anggota berdasarkan nama')
        .setMinValues(1)
        .setMaxValues(1);
    if (action === 'kick' || action === 'transfer') {
        menu.setPlaceholder(`${labels[action]} • harus sedang di voice`);
    }
    return new ActionRowBuilder().addComponents(menu);
}

function catatAksiPanelVoice(guildId, room, user, aksi) {
    catatLogMod(guildId, `🔊 [VOICE PANEL] ${user.tag} ${aksi} di ${room.name} (${room.id}).`, 'voice-panel');
}

function buatEmbedLogVoice(member, event) {
    const bergabung = event === 'join';
    return new EmbedBuilder()
        .setColor(bergabung ? SUCCESS_COLOR : ERROR_COLOR)
        .setDescription(`${member} ${bergabung ? 'joined the voice channels.' : 'left the voice channel.'}`);
}

async function jalankanAksiAnggotaVoice(interaction, room, action, targetId, server, ownerId) {
    const reply = options => interaction.isUserSelectMenu()
        ? interaction.followUp({ ...options, ephemeral: true })
        : interaction.reply({ ...options, ephemeral: true });
    const target = await interaction.guild.members.fetch(targetId).catch(error => {
        console.error('Gagal mencari anggota untuk pengaturan voice:', error);
        return null;
    });
    if (!target || target.user.bot || target.id === ownerId) {
        await reply({ content: 'Anggota tidak valid atau merupakan pemilik channel.' });
        return;
    }
    if ((action === 'transfer' || action === 'kick') && target.voice.channelId !== room.id) {
        await reply({ content: 'Untuk aksi ini, anggota harus sedang berada di room voice yang sama.' });
        return;
    }
    if (action === 'kick') {
        await target.voice.disconnect('Dikeluarkan oleh pemilik voice sementara');
        catatAksiPanelVoice(interaction.guild.id, room, interaction.user, `mengeluarkan ${target.user.tag}`);
        await reply({ content: `👢 ${target.user.tag} dikeluarkan dari room.` });
        return;
    }
    if (action === 'trust' || action === 'invite' || action === 'untrust' || action === 'block' || action === 'unblock') {
        if (action === 'untrust' || action === 'unblock') {
            await room.permissionOverwrites.delete(target.id);
            catatAksiPanelVoice(interaction.guild.id, room, interaction.user, `mencabut akses ${target.user.tag}`);
            await reply({ content: `✅ Izin khusus ${target.user.tag} dihapus.` });
            return;
        }
        await room.permissionOverwrites.edit(target.id, action === 'block'
            ? { ViewChannel: false, Connect: false }
            : { ViewChannel: true, Connect: true, Speak: true });
        catatAksiPanelVoice(
            interaction.guild.id,
            room,
            interaction.user,
            `${action === 'block' ? 'memblokir' : action === 'trust' ? 'memberi trust kepada' : 'mengundang'} ${target.user.tag}`
        );
        await reply({
            content: action === 'block'
                ? `⛔ ${target.user.tag} diblokir dari room.`
                : `✅ ${target.user.tag} sekarang dapat melihat dan masuk ke room.`
        });
        return;
    }
    if (action === 'transfer') {
        await room.permissionOverwrites.edit(target.id, { ViewChannel: true, Connect: true, Speak: true });
        await room.permissionOverwrites.edit(ownerId, { ViewChannel: null, Connect: null, Speak: null });
        server.voice.rooms[room.id] = target.id;
        simpanOwoState();
        catatAksiPanelVoice(interaction.guild.id, room, interaction.user, `mentransfer kepemilikan kepada ${target.user.tag}`);
        await reply({ content: `👑 Kepemilikan room dipindahkan ke ${target}.` });
        return;
    }
    await interaction.reply({ content: 'Aksi anggota voice tidak dikenal.', ephemeral: true });
}

const HELP_CATEGORY_META = Object.freeze({
    public: {
        ringkasan: { judul: '📘 Panduan Singkat', info:
            '**Cara pakai**\n' +
            '• Awali command dengan `ltn `.\n' +
            '• Command juga tersedia lewat slash `/`; pilih nama command, lalu isi opsi `input` dengan argumen yang sama.\n' +
            '• Ganti `<...>` dengan nilai yang diminta; `[...]` berarti opsional.\n' +
            '• Gunakan mention Discord untuk anggota, role, atau channel.\n\n' +
            '**Bantuan admin**\n' +
            '• Admin dengan izin **Manage Server** dapat menjalankan `ltn help admin`; panduan dikirim melalui DM.\n\n' +
            '**Ticket**\n' +
            '• Gunakan panel Ticket untuk mengirim laporan, ide update, atau pesan lainnya.'
        },
        voice: { judul: '🔊 Voice Sementara', info:
            'Masuk ke lobby yang disiapkan server untuk membuat voice sementara. Pengaturan room berlaku saat kamu berada di room sementara milikmu.\n' +
            'Panel voice juga menyediakan kunci, trust/invite, block, claim, reset, dan hapus; aksi anggota dapat dicari berdasarkan nama.'
        },
        ekonomi: { judul: '💰 Ekonomi & Koleksi', info: '' },
        game: { judul: '🎮 Mini-Game', info:
            '• Slot: 2 simbol sama mendapat 1,5× taruhan; 3 simbol sama mendapat 5×.\n' +
            '• Semua game tersedia di **Dashboard → Main Game**.\n' +
            '• Jeda antarpanggilan: 5 detik per game.\n' +
            '• Taruhan dapat memakai titik ribuan (`1.000.000`) atau `all`.'
        },
        musik: { judul: '🎵 Pemutar Musik', info:
            'Spotify dipakai untuk membaca metadata lagu; audio diputar dari hasil padanan YouTube karena Spotify tidak menyediakan streaming audio melalui play-dl.\n' +
            'Kontrol pemutaran hanya dapat digunakan oleh anggota yang berada di voice channel bot.'
        },
        confession: { judul: '🤫 Anonymous Confessions', info:
            'Kirim pesan atau poll secara anonim di channel confession server. Gunakan tombol **Reply** pada postingan untuk membalas secara anonim di dalam thread.\n' +
            'Identitas pengirim disembunyikan sepenuhnya dari anggota maupun admin server.'
        }
    },
    admin: {
        moderasi: { judul: '🛡️ Moderasi', info:
            'Command yang mengubah moderasi memerlukan izin yang disebutkan pada tiap command.'
        },
        pengaturan: { judul: '⚙️ Admin & Komunitas', info:
            'Command pada kategori ini memerlukan izin **Manage Server**. Auto-respon mencocokkan pemicu di seluruh isi pesan. Welcome, goodbye, dan auto-role juga memerlukan Server Members Intent serta izin bot yang sesuai.'
        },
        voice: { judul: '🔊 Konfigurasi Voice', info:
            'Pemilik room sementara tetap mengelola room miliknya melalui command publik/panel; command moderator memerlukan izin voice yang sesuai.'
        }
    }
});

const HELP_COMMANDS = Object.freeze([
    { audience: 'public', category: 'ringkasan', usage: '`ltn help` / `ltn bantuan`', description: 'buka panduan command publik.' },
    { audience: 'public', category: 'ringkasan', usage: '`ltn status`', description: 'lihat status uptime, ping, server, dan pemakaian RAM bot.' },
    { audience: 'public', category: 'ringkasan', usage: '`ltn afk [alasan]`', description: 'pasang status AFK; otomatis memberi tahu saat kamu di-tag.' },
    { audience: 'public', category: 'ringkasan', usage: '`ltn reminder [durasi] [pesan]`', description: 'kelola atau buat pengingat pribadi lewat panel interaktif.' },
    { audience: 'public', category: 'voice', usage: '`ltn vc panel`', description: 'kirim ulang panel ke chat voice milikmu.' },
    { audience: 'public', category: 'voice', usage: '`ltn vc owner` / `ltn vc pemilik`', description: 'lihat pemilik room sementara.' },
    { audience: 'public', category: 'voice', usage: '`ltn vc lock` / `ltn vc unlock`', description: 'kunci atau buka room milikmu.' },
    { audience: 'public', category: 'voice', usage: '`ltn vc limit <0-99>`', description: 'atur batas anggota; `0` berarti tanpa batas.' },
    { audience: 'public', category: 'voice', usage: '`ltn vc name <nama>`', description: 'ganti nama room.' },
    { audience: 'public', category: 'voice', usage: '`ltn vc transfer @anggota` / `ltn vc kick @anggota`', description: 'alihkan kepemilikan atau keluarkan anggota dari room milikmu.' },
    { audience: 'public', category: 'voice', usage: '`ltn mutevc` / `ltn unmutevc`', description: 'mute/unmute anggota di room milikmu; moderator juga dapat menggunakan izin Mute Members.' },
    { audience: 'public', category: 'voice', usage: '`ltn dc @anggota`', description: 'putuskan anggota dari room milikmu; moderator memerlukan Move Members.' },

    { audience: 'public', category: 'ekonomi', usage: '`ltn cash` / `ltn bal` / `ltn saldo`', description: 'cek saldo koin.' },
    { audience: 'public', category: 'ekonomi', usage: '`ltn daily`', description: 'klaim hadiah harian.' },
    { audience: 'public', category: 'ekonomi', usage: '`ltn top` / `ltn leaderboard`', description: 'lihat papan saldo server.' },
    { audience: 'public', category: 'ekonomi', usage: '`ltn profil`', description: 'buka dashboard privat; `ltn profile @anggota` melihat profil publik.' },
    { audience: 'public', category: 'ekonomi', usage: '`ltn rank [@anggota]`', description: 'lihat Rank Card bergambar, peringkat level server, tema custom, dan hadiah role.' },
    { audience: 'public', category: 'ekonomi', usage: '`ltn work`', description: 'kerja shift interaktif berbasis tombol untuk mendapat koin & bonus EXP.' },
    { audience: 'public', category: 'ekonomi', usage: '`ltn quest` / `ltn misi`', description: 'lihat & klaim hadiah misi harian untuk koin & EXP ekstra.' },
    { audience: 'public', category: 'ekonomi', usage: '`ltn history [@anggota]` / `ltn riwayat [@anggota]`', description: 'lihat riwayat transaksi dan permainan.' },
    { audience: 'public', category: 'ekonomi', usage: '`ltn send @anggota <jumlah/all>`', description: 'transfer koin; alias `pay` dan `transfer`.' },
    { audience: 'public', category: 'ekonomi', usage: '`ltn pray @anggota` / `ltn curse @anggota`', description: 'aksi dengan cooldown.' },
    { audience: 'public', category: 'ekonomi', usage: '`ltn shop` / `ltn toko`', description: 'buka toko server interaktif untuk membeli item & booster.' },
    { audience: 'public', category: 'ekonomi', usage: '`ltn buy <barang> [jumlah]` / `ltn beli <barang> [jumlah]`', description: 'beli item toko.' },
    { audience: 'public', category: 'ekonomi', usage: '`ltn inventory` / `ltn inv` / `ltn tas`', description: 'lihat & gunakan item di inventory secara interaktif.' },
    { audience: 'public', category: 'ekonomi', usage: '`ltn use <item>` / `ltn pakai <item>`', description: 'gunakan item (`umpan`, `xpboost`, atau `peti`).' },
    { audience: 'public', category: 'ekonomi', usage: '`ltn hunt`', description: 'berburu hewan & raih EXP; Umpan Hoki membuka peluang tangkapan ganda.' },
    { audience: 'public', category: 'ekonomi', usage: '`ltn zoo`', description: 'buka panel koleksi zoo, jual duplikat, & pasang umpan.' },
    { audience: 'public', category: 'ekonomi', usage: '`ltn dex` / `ltn ensiklopedia`', description: 'lihat ensiklopedia spesies hewan & milestone hadiah koin/EXP.' },
    { audience: 'public', category: 'ekonomi', usage: '`ltn sell all` / `ltn sell duplikat`', description: 'jual semua hewan atau jual duplikatnya saja.' },

    { audience: 'public', category: 'game', usage: '`ltn cf <jumlah/all>` / `ltn coinflip <jumlah/all>`', description: 'main coinflip 50/50 dengan bonus streak & EXP.' },
    { audience: 'public', category: 'game', usage: '`ltn s <jumlah/all>` / `ltn sl <jumlah/all>` / `ltn slot <jumlah/all>`', description: 'Animal Slot dengan bonus streak & EXP.' },
    { audience: 'public', category: 'game', usage: '`ltn mn <jumlah/all> [bom 1-8]` / `ltn mines <jumlah/all> [bom 1-8]`', description: 'main Mines dengan bonus streak & EXP.' },
    { audience: 'public', category: 'game', usage: '`ltn gb <jumlah/all>` / `ltn gamble <jumlah/all>`', description: 'main adu angka dengan bonus streak & EXP.' },

    { audience: 'public', category: 'musik', usage: '`ltn play <URL/judul>`', description: 'putar YouTube, cari lagu, atau masukkan tautan track/album/playlist Spotify.' },
    { audience: 'public', category: 'musik', usage: '`ltn pause` / `ltn resume`', description: 'jeda atau lanjutkan pemutaran.' },
    { audience: 'public', category: 'musik', usage: '`ltn skip` / `ltn stop`', description: 'lewati lagu atau hentikan pemutaran dan keluar dari voice.' },
    { audience: 'public', category: 'musik', usage: '`ltn queue`', description: 'lihat lagu yang sedang diputar dan antrean.' },
    { audience: 'public', category: 'musik', usage: '`ltn shuffle`', description: 'acak urutan lagu di dalam antrean.' },
    { audience: 'public', category: 'musik', usage: '`ltn fav` / `ltn favorit`', description: 'buka daftar lagu favorit pribadi & putar langsung.' },
    { audience: 'public', category: 'musik', usage: '`ltn volume <1-100>`', description: 'atur volume pemutar; tombol Set Volume pada panel membuka pengaturan volume.' },
    { audience: 'public', category: 'musik', usage: '`ltn loop [on/off]` / `ltn autoplay [on/off]`', description: 'aktifkan ulang lagu atau putar rekomendasi YouTube setelah antrean habis.' },
    { audience: 'public', category: 'musik', usage: '`ltn panel`', description: 'tampilkan ulang panel pemutar musik di channel ini.' },

    { audience: 'public', category: 'confession', usage: '`ltn confess [#hex] <pesan>`', description: 'kirim confession anonim (bisa sertakan warna #hex & lampiran foto; pesanmu otomatis dihapus).' },

    { audience: 'admin', category: 'moderasi', usage: '`ltn kick @anggota`', description: 'keluarkan anggota (Kick Members).' },
    { audience: 'admin', category: 'moderasi', usage: '`ltn clear <1-100>`', description: 'hapus pesan (Manage Messages).' },
    { audience: 'admin', category: 'moderasi', usage: '`ltn timeout @anggota <durasi> [alasan]`', description: 'timeout anggota, misalnya `30m` atau `2h` (Moderate Members).' },
    { audience: 'admin', category: 'moderasi', usage: '`ltn slowmode [#channel] <0-21600>`', description: 'atur slowmode (Manage Channels).' },
    { audience: 'admin', category: 'moderasi', usage: '`ltn lock [#channel]` / `ltn unlock [#channel]`', description: 'kunci/buka channel teks (Manage Channels).' },
    { audience: 'admin', category: 'moderasi', usage: '`ltn filter tambah <kata/frasa>` / `hapus <kata/frasa>` / `daftar`', description: 'kelola filter (Manage Messages).' },
    { audience: 'admin', category: 'moderasi', usage: '`ltn filter ignore-channel #channel` / `unignore-channel #channel`', description: 'kelola pengecualian filter channel.' },
    { audience: 'admin', category: 'moderasi', usage: '`ltn filter ignore-role @role` / `unignore-role @role`', description: 'kelola pengecualian filter role.' },
    { audience: 'admin', category: 'moderasi', usage: '`ltn modlog set #channel` / `ltn modlog off`', description: 'atur log moderasi (Manage Server).' },
    { audience: 'admin', category: 'moderasi', usage: '`ltn modsummary [24h/7d] [kategori]`', description: 'lihat ringkasan moderasi (Manage Server).' },
    { audience: 'admin', category: 'moderasi', usage: '`ltn mutevc` / `ltn unmutevc`', description: 'mute/unmute voice; moderator perlu Mute Members.' },
    { audience: 'admin', category: 'moderasi', usage: '`ltn dc @anggota`', description: 'putuskan anggota dari voice (Move Members).' },

    { audience: 'admin', category: 'pengaturan', usage: '`ltn welcome set #channel [pesan]` / `ltn welcome pesan <pesan>` / `ltn welcome off`', description: 'atur pesan anggota masuk.' },
    { audience: 'admin', category: 'pengaturan', usage: '`ltn goodbye set #channel [pesan]` / `ltn goodbye pesan <pesan>` / `ltn goodbye off`', description: 'atur pesan anggota keluar.' },
    { audience: 'admin', category: 'pengaturan', usage: '`ltn autorole set @role` / `ltn autorole off`', description: 'atur role otomatis anggota baru.' },
    { audience: 'admin', category: 'pengaturan', usage: '`ltn verify setup #channel @role`', description: 'kirim panel verifikasi.' },
    { audience: 'admin', category: 'pengaturan', usage: '`ltn reportpanel [#channel]`', description: 'kirim panel laporan.' },
    { audience: 'admin', category: 'pengaturan', usage: '`ltn adminpanel [#channel]`', description: 'kirim panel konfigurasi admin.' },
    { audience: 'admin', category: 'pengaturan', usage: '`ltn sendall <jumlah-per-orang>` / `ltn rain <jumlah-per-orang>`', description: 'bagikan koin ke semua anggota manusia termasuk yang offline; total biaya dipotong dari saldo admin (Manage Server).' },
    { audience: 'admin', category: 'pengaturan', usage: '`ltn ticketpanel #panel [#list-ticket]` / `ltn ticketpanel off`', description: 'atur panel publik dan channel antrean privat; satu channel juga didukung. Alias lama: `ltn requestpanel`.' },
    { audience: 'admin', category: 'pengaturan', usage: '`ltn confesspanel #channel` / `ltn confesspanel off`', description: 'atur channel & panel confession anonim (Manage Server).' },
    { audience: 'admin', category: 'pengaturan', usage: '`ltn giveawaypanel [#channel]`', description: 'kirim panel kontrol giveaway interaktif (Manage Server).' },
    { audience: 'admin', category: 'pengaturan', usage: '`ltn giveaway <durasi> <pemenang> <hadiah>`', description: 'buat atau kelola giveaway interaktif (Manage Server).' },
    { audience: 'admin', category: 'pengaturan', usage: '`ltn levelrole` / `ltn levelrole tambah <level> @role`', description: 'atur hadiah role otomatis per level (Manage Server).' },
    { audience: 'admin', category: 'pengaturan', usage: '`ltn announce #channel <pesan>` / `ltn announce jadwal #channel <durasi> <pesan>`', description: 'kirim pengumuman atau jadwalkan hingga 7 hari (alias `pengumuman`).' },
    { audience: 'admin', category: 'pengaturan', usage: '`ltn backup buat` / `daftar` / `pulihkan <id>`', description: 'kelola backup konfigurasi server.' },
    { audience: 'admin', category: 'pengaturan', usage: '`ltn economy set daily <jumlah>` / `ltn economy set start <jumlah>`', description: 'atur hadiah daily atau saldo awal (alias `ekonomi`).' },
    { audience: 'admin', category: 'pengaturan', usage: '`ltn autorespon tambah <kata> | <balasan>` / `hapus <kata>` / `daftar` / `aktif` / `nonaktif`', description: 'kelola auto-respon (alias `auto-respon` / `autoresponse`).' },
    { audience: 'admin', category: 'pengaturan', usage: '`ltn bothealth`', description: 'buka panel kesehatan RAM, cache, dan disk khusus owner bot.' },

    { audience: 'admin', category: 'voice', usage: '`ltn vc setup [#lobby]`', description: 'atur lobby voice sementara (Manage Channels).' },
    { audience: 'admin', category: 'voice', usage: '`ltn vc panel #channel` / `ltn vc panel setup #channel`', description: 'kirim/perbarui panel voice bersama (Manage Server).' },
    { audience: 'admin', category: 'voice', usage: '`ltn vc panel off`', description: 'nonaktifkan panel voice bersama (Manage Server).' },
    { audience: 'admin', category: 'voice', usage: '`ltn join vc`', description: 'masukkan bot ke voice tempat admin berada (Manage Server); bot tetap di voice sampai dikeluarkan dari channel.' }
]);

const SLASH_COMMAND_ROUTES = new Map();
for (const item of HELP_COMMANDS) {
    for (const [, usage] of item.usage.matchAll(/`ltn\s+([^`]+)`/g)) {
        const [first, second] = usage.trim().toLowerCase().split(/\s+/);
        const route = ['join', 'leave'].includes(first) && second === 'vc' ? `${first} vc` : first;
        const name = route.replace(/\s+/g, '-');
        if (!SLASH_COMMAND_ROUTES.has(name)) {
            SLASH_COMMAND_ROUTES.set(name, item.description.replace(/[`*_]/g, '').slice(0, 100));
        }
    }
}

const SLASH_COMMANDS = [...SLASH_COMMAND_ROUTES].map(([name, description]) => {
    const builder = new SlashCommandBuilder()
        .setName(name)
        .setDescription(description || `Jalankan command ${name}.`)
        .addStringOption(option => option
            .setName('input')
            .setDescription('Argumen tambahan sesuai format command.')
            .setMaxLength(2000)
            .setRequired(['play', 'volume'].includes(name)));
    if (name === 'confess') {
        builder
            .addAttachmentOption(option => option
                .setName('photo')
                .setDescription('Lampiran foto opsional untuk confession anonim.')
                .setRequired(false))
            .addStringOption(option => option
                .setName('color')
                .setDescription('Warna garis pinggir opsional (misal #ff6b6b; kosong = pink bawaan).')
                .setMaxLength(20)
                .setRequired(false));
    }
    return builder.toJSON();
});

function formatDurasiMusik(durasi) {
    if (!Number.isFinite(durasi) || durasi <= 0) return 'Live';
    const totalDetik = Math.floor(durasi);
    const jam = Math.floor(totalDetik / 3600);
    const menit = Math.floor((totalDetik % 3600) / 60);
    const detik = totalDetik % 60;
    return jam
        ? `${jam}:${String(menit).padStart(2, '0')}:${String(detik).padStart(2, '0')}`
        : `${menit}:${String(detik).padStart(2, '0')}`;
}

function buatTrackYouTube(video, requestedBy, sourceUrl = video.url, platform = 'YouTube', artistOverride = null, thumbnailOverride = null, durationOverride = null) {
    if (!video || video.live || video.isLive) return null;
    const thumbnail = thumbnailOverride ||
        (Array.isArray(video.thumbnails) && video.thumbnails.length
            ? video.thumbnails[video.thumbnails.length - 1].url
            : null);
    return {
        title: video.title || 'Lagu tanpa judul',
        artist: artistOverride || video.channel?.name || video.author?.name || 'YouTube',
        duration: Number.isFinite(durationOverride) ? durationOverride : video.durationInSec ?? video.lengthSeconds,
        thumbnail,
        sourceUrl,
        playUrl: video.url || `https://www.youtube.com/watch?v=${video.id}`,
        platform,
        requestedBy
    };
}

async function cariTrackSpotify(track, requestedBy) {
    const artis = Array.isArray(track.artists) ? track.artists.map(artist => artist.name).join(' ') : '';
    const client = await ambilClientYouTube();
    const [video] = await client.search(`${track.name} ${artis}`, { limit: 1 });
    if (!video) return null;
    const thumbnail = track.thumbnail?.url || track.album?.thumbnail?.url || null;
    return buatTrackYouTube(
        video,
        requestedBy,
        track.url,
        'Spotify',
        artis || 'Spotify',
        thumbnail,
        track.durationInSec
    );
}

async function cariTrackMusik(input, requestedBy) {
    const jenis = await playDl.validate(input);
    if (jenis === 'yt_video') {
        const client = await ambilClientYouTube();
        const info = await client.getInfo(input);
        const track = buatTrackYouTube(info.videoDetails, requestedBy);
        if (!track) throw new Error('Video live tidak dapat dimasukkan ke antrean.');
        return [track];
    }
    if (jenis === 'yt_playlist') {
        const client = await ambilClientYouTube();
        const playlist = await client.getPlaylist(input, { limit: MAX_PLAYLIST_TRACKS });
        const tracks = playlist.videos
            .map(video => buatTrackYouTube(video, requestedBy))
            .filter(Boolean);
        if (!tracks.length) throw new Error('Playlist tidak berisi video yang dapat diputar.');
        return tracks;
    }
    if (['sp_track', 'sp_playlist', 'sp_album'].includes(jenis)) {
        const spotifyData = await playDl.spotify(input);
        let spotifyTracks;
        if (spotifyData.type === 'track') {
            spotifyTracks = [spotifyData];
        } else {
            try {
                spotifyTracks = spotifyData.page(1) || [];
            } catch {
                spotifyTracks = [];
            }
            if (!spotifyTracks.length) {
                await spotifyData.fetch();
                spotifyTracks = spotifyData.page(1) || [];
            }
            spotifyTracks = spotifyTracks.slice(0, MAX_PLAYLIST_TRACKS);
        }
        const tracks = [];
        for (const track of spotifyTracks) {
            const resolved = await cariTrackSpotify(track, requestedBy);
            if (resolved) tracks.push(resolved);
        }
        if (!tracks.length) throw new Error('Lagu Spotify tidak memiliki hasil audio yang cocok di YouTube.');
        return tracks;
    }
    if (jenis !== 'search') {
        throw new Error('Tautan ini tidak didukung. Gunakan tautan YouTube/Spotify atau judul lagu.');
    }

    const client = await ambilClientYouTube();
    const [video] = await client.search(input, { limit: 1 });
    const track = video ? buatTrackYouTube(video, requestedBy) : null;
    if (!track) throw new Error('Lagu tidak ditemukan. Coba judul atau tautan lain.');
    return [track];
}

const MAX_FAVORITE_TRACKS = 25;
const MUSIC_IDLE_LEAVE_MS = 3 * 60 * 1000;

function batalkanIdleMusik(state) {
    if (state?.idleTimer) {
        clearTimeout(state.idleTimer);
        state.idleTimer = null;
    }
}

function jadwalkanIdleMusik(state, reason = 'idle') {
    if (!state || !state.connection) return;
    batalkanIdleMusik(state);
    state.idleTimer = setTimeout(async () => {
        state.idleTimer = null;
        if (!state.connection || state.stopping) return;
        const connChannelId = state.connection.joinConfig?.channelId;
        const guild = client.guilds.cache.get(state.guildId);
        const channel = connChannelId && guild ? guild.channels.cache.get(connChannelId) : null;
        const humanCount = channel?.members
            ? [...channel.members.values()].filter(m => m?.user && !m.user.bot).length
            : 0;
        const sedangIdle = !state.current && !state.starting && state.queue.length === 0;
        if (reason === 'empty' ? humanCount > 0 : (!sedangIdle && humanCount > 0)) return;
        await jalankanAksiMusik(state, 'stop');
        await perbaruiPanelMusik(state);
        if (state.textChannel) {
            state.textChannel.send(
                humanCount === 0
                    ? '⏹️ Bot keluar otomatis karena voice channel kosong selama 3 menit.'
                    : '⏹️ Bot keluar otomatis karena pemutar musik idle selama 3 menit.'
            ).catch(() => {});
        }
    }, MUSIC_IDLE_LEAVE_MS);
    if (typeof state.idleTimer.unref === 'function') state.idleTimer.unref();
}

function buatPayloadFavoritMusik(guildId, userId, pemain, note = null) {
    const favs = Array.isArray(pemain.favoriteTracks) ? pemain.favoriteTracks : [];
    const deskripsi = favs.length
        ? favs.slice(0, 15).map((t, i) => `**${i + 1}.** [${amanUntukTeksDiscord(t.title)}](${t.sourceUrl}) — ${amanUntukTeksDiscord(t.artist || 'YouTube')} (${formatDurasiMusik(t.duration)})`).join('\n')
        : 'Belum ada lagu favorit. Tekan tombol **💜 Like** pada panel musik saat lagu diputar!';

    const embed = new EmbedBuilder()
        .setColor(THEME_COLOR)
        .setTitle(`⭐ Playlist Favorit Pribadi (${favs.length}/${MAX_FAVORITE_TRACKS})`)
        .setDescription(`${note ? `> ${note}\n\n` : ''}${deskripsi.slice(0, 3800)}`)
        .setFooter({ text: 'Pilih lagu dari menu di bawah untuk langsung memutar / menambahkan ke antrean' })
        .setTimestamp();

    const rows = [];
    if (favs.length > 0) {
        rows.push(new ActionRowBuilder().addComponents(
            new StringSelectMenuBuilder()
                .setCustomId(`music-fav-play:${guildId}:${userId}`)
                .setPlaceholder('Putar / antrekan lagu favorit...')
                .addOptions(favs.slice(0, MAX_FAVORITE_TRACKS).map((t, idx) => ({
                    label: String(t.title || `Lagu ${idx + 1}`).slice(0, 100),
                    value: String(idx),
                    description: `${t.artist || 'YouTube'} • ${formatDurasiMusik(t.duration)}`.slice(0, 100),
                    emoji: '🎵'
                })))
        ));
    }
    return { embeds: [embed], components: rows };
}

function buatStateMusik(guildId) {
    const player = createAudioPlayer({
        behaviors: { noSubscriber: NoSubscriberBehavior.Pause }
    });
    const state = {
        guildId,
        player,
        connection: null,
        queue: [],
        current: null,
        currentStream: null,
        playerMessage: null,
        textChannel: null,
        volume: 0.7,
        loop: false,
        autoplay: false,
        starting: false,
        skipping: false,
        stopping: false,
        idleTimer: null
    };
    player.on(AudioPlayerStatus.Idle, () => {
        if (!state.stopping) void mulaiTrackBerikutnya(state);
    });
    player.on('error', error => {
        console.error(`Audio player error di server ${guildId}:`, error);
    });
    musicQueues.set(guildId, state);
    return state;
}

function ambilStateMusik(guildId) {
    return musicQueues.get(guildId) || buatStateMusik(guildId);
}

function buatPanelMusik(state) {
    const track = state.current;
    const queuePreview = state.queue.slice(0, 5)
        .map((item, index) => `**${index + 1}.** [${item.title}](${item.sourceUrl}) — ${formatDurasiMusik(item.duration)}`);
    const description = track
        ? `[${track.title}](${track.sourceUrl})\n${track.artist} • ${formatDurasiMusik(track.duration)}`
        : 'Belum ada lagu yang diputar. Gunakan `/play` atau `ltn play` untuk memulai.';
    const embed = new EmbedBuilder()
        .setColor(THEME_COLOR)
        .setTitle(track ? '▶️ Now Playing' : '🎵 Music Player')
        .setDescription(description)
        .addFields(
            { name: 'Requested by', value: track ? `<@${track.requestedBy}>` : '—', inline: true },
            { name: 'Queue', value: `${state.queue.length} song${state.queue.length === 1 ? '' : 's'}`, inline: true },
            {
                name: '🔊 Volume · Autoplay · Loop',
                value: `${Math.round(state.volume * 100)}% · ${state.autoplay ? 'On' : 'Off'} · ${state.loop ? 'On' : 'Off'}`,
                inline: false
            }
        )
        .setFooter({ text: track ? `Source: ${track.platform}` : 'YouTube & Spotify links supported' })
        .setTimestamp();
    if (track?.thumbnail && /^https?:\/\//i.test(track.thumbnail)) embed.setThumbnail(track.thumbnail);
    if (queuePreview.length) {
        embed.addFields({ name: 'Up next', value: queuePreview.join('\n') });
    }

    const controls = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId('music:pause')
            .setLabel(state.player.state.status === AudioPlayerStatus.Paused ? 'Resume' : 'Pause')
            .setEmoji(state.player.state.status === AudioPlayerStatus.Paused ? '▶️' : '⏸️')
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(!track),
        new ButtonBuilder()
            .setCustomId('music:skip')
            .setLabel('Skip')
            .setEmoji('⏭️')
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(!track),
        new ButtonBuilder()
            .setCustomId('music:stop')
            .setLabel('Stop')
            .setEmoji('⏹️')
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(!track && !state.queue.length),
        new ButtonBuilder()
            .setCustomId('music:shuffle')
            .setLabel('Shuffle')
            .setEmoji('🔀')
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(state.queue.length < 2)
    );
    const playbackOptions = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId('music:volume')
            .setLabel('Set Volume')
            .setEmoji('🔊')
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(!track),
        new ButtonBuilder()
            .setCustomId('music:loop')
            .setLabel(state.loop ? 'Loop On' : 'Loop Off')
            .setEmoji('🔁')
            .setStyle(state.loop ? ButtonStyle.Primary : ButtonStyle.Secondary)
            .setDisabled(!track),
        new ButtonBuilder()
            .setCustomId('music:autoplay')
            .setLabel(state.autoplay ? 'Autoplay On' : 'Autoplay Off')
            .setEmoji('♾️')
            .setStyle(state.autoplay ? ButtonStyle.Primary : ButtonStyle.Secondary)
    );
    const extraControls = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId('music:like')
            .setLabel('Like & Simpan')
            .setEmoji('💜')
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(!track),
        new ButtonBuilder()
            .setCustomId('music:favs')
            .setLabel('Favorit Saya')
            .setEmoji('⭐')
            .setStyle(ButtonStyle.Primary)
    );
    return { embeds: [embed], components: [controls, playbackOptions, extraControls] };
}

async function perbaruiPanelMusik(state) {
    if (!state.playerMessage && !state.textChannel) return;
    const payload = buatPanelMusik(state);
    if (state.playerMessage) {
        try {
            await state.playerMessage.edit(payload);
            return;
        } catch (error) {
            console.error(`Gagal memperbarui panel musik di server ${state.guildId}:`, error);
            state.playerMessage = null;
        }
    }
    if (!state.textChannel) return;
    try {
        state.playerMessage = await state.textChannel.send(payload);
    } catch (error) {
        console.error(`Gagal mengirim panel musik di server ${state.guildId}:`, error);
    }
}

async function cariTrackAutoplay(state, previousTrack) {
    if (!previousTrack?.playUrl) return null;
    try {
        const client = await ambilClientYouTube();
        const relatedVideos = await client.getRelated(previousTrack.playUrl);
        for (const related of relatedVideos.slice(0, 5)) {
            const track = buatTrackYouTube(related, previousTrack.requestedBy);
            if (track && track.playUrl !== previousTrack.playUrl) return track;
        }
    } catch (error) {
        console.error(`Gagal mencari rekomendasi autoplay di server ${state.guildId}:`, error);
    }
    return null;
}

async function mulaiTrackBerikutnya(state) {
    if (state.starting || state.stopping || state.player.state.status !== AudioPlayerStatus.Idle) return;
    state.starting = true;
    let gagalMemulai = false;
    try {
        const trackSebelumnya = state.current;
        const skipCurrent = state.skipping;
        state.skipping = false;
        let track = !skipCurrent && state.loop ? trackSebelumnya : state.queue.shift();
        if (!track && !skipCurrent && state.autoplay) {
            track = await cariTrackAutoplay(state, trackSebelumnya);
        }
        if (!track) {
            state.current = null;
            state.currentStream = null;
            jadwalkanIdleMusik(state, 'idle');
            await perbaruiPanelMusik(state);
            return;
        }

        batalkanIdleMusik(state);
        state.current = track;
        const client = await ambilClientYouTube();
        const info = await client.getInfo(track.playUrl);
        const audioFormat = info.formats
            .filter(format => format.hasAudio && !format.hasVideo && !format.isDrm && !format.isOtf)
            .sort((a, b) => {
                const opusPreference = Number(Boolean(b.audioCodec?.startsWith('opus'))) -
                    Number(Boolean(a.audioCodec?.startsWith('opus')));
                return opusPreference || (b.audioBitrate || 0) - (a.audioBitrate || 0);
            })[0];
        if (!audioFormat) throw new Error('YouTube tidak menyediakan format audio yang dapat diputar.');
        const audioStream = client.download(info, { format: audioFormat });
        const inputType = audioFormat.container === 'webm' && audioFormat.audioCodec?.startsWith('opus')
            ? StreamType.WebmOpus
            : StreamType.Arbitrary;
        const resource = createAudioResource(audioStream, {
            inputType,
            inlineVolume: true,
            metadata: track
        });
        resource.volume?.setVolume(state.volume);
        state.currentStream = { stream: audioStream };
        state.player.play(resource);
        await perbaruiPanelMusik(state);
    } catch (error) {
        gagalMemulai = true;
        state.current = null;
        state.currentStream = null;
        console.error(`Gagal memulai lagu di server ${state.guildId}:`, error);
        if (state.textChannel) {
            try {
                await state.textChannel.send('⚠️ Lagu gagal diputar. Saya akan mencoba lagu berikutnya jika ada.');
            } catch (sendError) {
                console.error(`Gagal mengirim notifikasi pemutar musik di server ${state.guildId}:`, sendError);
            }
        }
        await perbaruiPanelMusik(state);
    } finally {
        state.starting = false;
    }
    if (gagalMemulai && state.queue.length) setImmediate(() => void mulaiTrackBerikutnya(state));
}

async function hubungkanPemutarMusik(state, message, voiceChannel) {
    const botMember = message.guild.members.me;
    if (!botMember) throw new Error('Data anggota bot belum tersedia. Coba lagi sebentar.');
    const permissions = voiceChannel.permissionsFor(botMember);
    if (!permissions?.has(PermissionsBitField.Flags.ViewChannel) ||
        !permissions?.has(PermissionsBitField.Flags.Connect) ||
        !permissions?.has(PermissionsBitField.Flags.Speak)) {
        throw new Error('Bot memerlukan izin View Channel, Connect, dan Speak pada voice channel tersebut.');
    }

    let connection = getVoiceConnection(message.guild.id);
    if (connection && connection.joinConfig.channelId !== voiceChannel.id) {
        throw new Error(`Bot sedang terhubung ke <#${connection.joinConfig.channelId}>.`);
    }
    if (!connection) {
        if (!message.guild.voiceAdapterCreator) {
            throw new Error('Gateway voice Discord belum siap. Tunggu beberapa saat lalu coba kembali.');
        }
        connection = joinVoiceChannel({
            channelId: voiceChannel.id,
            guildId: message.guild.id,
            adapterCreator: message.guild.voiceAdapterCreator,
            selfDeaf: true
        });
    }
    if (!monitoredVoiceConnections.has(connection)) {
        connection.on('error', error => {
            console.error(`Voice connection error di server ${message.guild.id}:`, error);
        });
        monitoredVoiceConnections.add(connection);
    }
    state.connection = connection;
    connection.subscribe(state.player);
    try {
        await entersState(connection, VoiceConnectionStatus.Ready, 15_000);
    } catch (error) {
        const failedState = connection.state;
        if (failedState.status !== VoiceConnectionStatus.Ready) {
            const reason = failedState.status === VoiceConnectionStatus.Disconnected
                ? `, reason ${failedState.reason}${'closeCode' in failedState ? `, close code ${failedState.closeCode}` : ''}`
                : '';
            console.error(
                `Voice connection timeout di server ${message.guild.id}: status ${failedState.status}${reason}`,
                error
            );
            if (getVoiceConnection(message.guild.id) === connection) connection.destroy();
            state.connection = null;
            const nextStep = failedState.status === VoiceConnectionStatus.Connecting
                ? 'Pastikan host/container mengizinkan koneksi UDP keluar ke Discord.'
                : 'Pastikan dependency terbaru sudah dipasang di server dan koneksi Gateway Discord stabil.';
            throw new Error(
                `Bot gagal terhubung ke voice channel (status ${failedState.status}${reason}). ${nextStep}`
            );
        }
    }
}

async function jalankanAksiMusik(state, action, input = '') {
    if (action === 'pause') {
        if (state.player.state.status !== AudioPlayerStatus.Playing) return 'Tidak ada lagu yang sedang berjalan.';
        state.player.pause(true);
        return '⏸️ Pemutaran dijeda.';
    }
    if (action === 'resume') {
        if (state.player.state.status !== AudioPlayerStatus.Paused) return 'Pemutaran tidak sedang dijeda.';
        state.player.unpause();
        return '▶️ Pemutaran dilanjutkan.';
    }
    if (action === 'skip') {
        if (!state.current) return 'Tidak ada lagu yang sedang diputar.';
        state.skipping = true;
        const stream = state.currentStream;
        state.currentStream = null;
        state.player.stop(true);
        stream?.stream?.destroy();
        return '⏭️ Lagu dilewati.';
    }
    if (action === 'stop') {
        batalkanIdleMusik(state);
        state.stopping = true;
        const stream = state.currentStream;
        state.currentStream = null;
        state.player.stop(true);
        stream?.stream?.destroy();
        state.queue.length = 0;
        state.current = null;
        state.currentStream = null;
        state.loop = false;
        state.autoplay = false;
        if (state.connection && getVoiceConnection(state.guildId) === state.connection) state.connection.destroy();
        state.connection = null;
        state.stopping = false;
        return '⏹️ Pemutaran dihentikan dan bot keluar dari voice channel.';
    }
    if (action === 'shuffle') {
        if (state.queue.length < 2) return 'ℹ️ Minimal butuh 2 lagu di antrean untuk diacak.';
        for (let i = state.queue.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [state.queue[i], state.queue[j]] = [state.queue[j], state.queue[i]];
        }
        return `🔀 **${state.queue.length} lagu** di antrean berhasil diacak!`;
    }
    if (action === 'volume') {
        const volume = Number(input);
        if (!Number.isInteger(volume) || volume < 1 || volume > 100) return 'Gunakan volume antara 1 sampai 100.';
        state.volume = volume / 100;
        const resource = state.player.state.resource;
        resource?.volume?.setVolume(state.volume);
        return `🔊 Volume diatur ke **${volume}%**.`;
    }
    if (action === 'loop' || action === 'autoplay') {
        const normalized = input.toLowerCase();
        if (normalized && !['on', 'off'].includes(normalized)) return `Gunakan \`on\` atau \`off\` untuk ${action}.`;
        const key = action === 'loop' ? 'loop' : 'autoplay';
        state[key] = normalized ? normalized === 'on' : !state[key];
        return `${action === 'loop' ? '🔁 Loop' : '♾️ Autoplay'} ${state[key] ? 'diaktifkan' : 'dinonaktifkan'}.`;
    }
    return null;
}

async function prosesCommandMusik(message, command, args) {
    if (!message.guild || !message.member) {
        return message.reply('⚠️ Pemutar musik hanya dapat digunakan di dalam server Discord.');
    }
    const input = args.join(' ').trim();
    if (command === 'fav' || command === 'favorit') {
        const serverData = ambilDataServer(message.guild.id);
        const pemain = ambilDataPemain(serverData, message.author.id, message.guild.id);
        return message.reply(buatPayloadFavoritMusik(message.guild.id, message.author.id, pemain));
    }
    if (command === 'panel') {
        const state = ambilStateMusik(message.guild.id);
        const previousMessage = state.playerMessage;
        state.textChannel = message.channel;
        try {
            state.playerMessage = await message.channel.send(buatPanelMusik(state));
        } catch (error) {
            console.error(`Gagal mengirim panel musik di server ${message.guild.id}:`, error);
            return message.reply('⚠️ Panel musik gagal dikirim. Periksa izin bot untuk mengirim pesan dan embed di channel ini.');
        }
        if (previousMessage && previousMessage.id !== state.playerMessage.id) {
            try {
                await previousMessage.delete();
            } catch (error) {
                console.error(`Gagal menghapus panel musik lama di server ${message.guild.id}:`, error);
            }
        }
        return message.reply('🎵 Panel pemutar musik ditampilkan di channel ini.');
    }
    if (command === 'play') {
        if (!input) return message.reply('Gunakan `/play input:<URL atau judul>` atau `ltn play <URL atau judul>`.');
        const voiceChannel = message.member.voice.channel;
        if (!voiceChannel || voiceChannel.type !== ChannelType.GuildVoice) {
            return message.reply('🔊 Masuk ke voice channel terlebih dahulu untuk memutar musik.');
        }

        let tracks;
        try {
            tracks = await cariTrackMusik(input, message.author.id);
        } catch (error) {
            console.error(`Gagal mencari lagu "${input}" di server ${message.guild.id}:`, error);
            return message.reply(`❌ ${error.message || 'Pencarian lagu gagal.'}`);
        }
        const state = ambilStateMusik(message.guild.id);
        if (state.queue.length + tracks.length > MAX_MUSIC_QUEUE) {
            return message.reply(`⚠️ Antrean dibatasi ${MAX_MUSIC_QUEUE} lagu. Hapus atau putar sebagian antrean terlebih dahulu.`);
        }
        try {
            await hubungkanPemutarMusik(state, message, voiceChannel);
        } catch (error) {
            return message.reply(`❌ ${error.message}`);
        }
        batalkanIdleMusik(state);
        state.textChannel = message.channel;
        const posisiPertama = state.queue.length + (state.current || state.starting ? 2 : 1);
        state.queue.push(...tracks);
        void mulaiTrackBerikutnya(state);
        const ringkasan = tracks.length > 1
            ? `✅ **${amanUntukTeksDiscord(tracks[0].title)}** dan ${tracks.length - 1} lagu lainnya ditambahkan ke antrean.`
            : `✅ **${amanUntukTeksDiscord(tracks[0].title)}** ditambahkan ke antrean.`;
        return message.reply(`${ringkasan} Posisi: **${posisiPertama}**.`);
    }

    const state = musicQueues.get(message.guild.id);
    if (!state) return message.reply('ℹ️ Belum ada pemutar musik aktif di server ini.');
    if (command === 'queue') {
        const description = [
            state.current ? `▶️ **Sedang diputar:** [${state.current.title}](${state.current.sourceUrl})` : 'Tidak ada lagu yang sedang diputar.',
            ...state.queue.slice(0, 10).map((track, index) =>
                `**${index + 1}.** [${track.title}](${track.sourceUrl}) — ${formatDurasiMusik(track.duration)}`
            ),
            state.queue.length > 10 ? `…dan ${state.queue.length - 10} lagu lainnya.` : ''
        ].filter(Boolean).join('\n');
        return message.reply({
            embeds: [new EmbedBuilder().setColor(THEME_COLOR).setTitle('🎵 Antrean Musik').setDescription(description)]
        });
    }

    const voiceChannelId = state.connection?.joinConfig.channelId;
    if (!voiceChannelId || message.member.voice.channelId !== voiceChannelId) {
        return message.reply('🔊 Kamu harus berada di voice channel yang sama dengan bot untuk mengontrol pemutar musik.');
    }
    if (command === 'pause' || command === 'resume' || command === 'skip' || command === 'stop' ||
        command === 'volume' || command === 'loop' || command === 'autoplay' || command === 'shuffle') {
        const result = await jalankanAksiMusik(state, command, input);
        await perbaruiPanelMusik(state);
        return message.reply(result || 'Command musik tidak dikenal.');
    }
    return null;
}

async function prosesTombolMusik(interaction) {
    const action = interaction.customId.slice('music:'.length);
    if (action === 'favs') {
        if (!interaction.guild) {
            await interaction.reply({ content: 'ℹ️ Playlist favorit hanya tersedia di dalam server.', ephemeral: true });
            return;
        }
        const serverData = ambilDataServer(interaction.guild.id);
        const pemain = ambilDataPemain(serverData, interaction.user.id, interaction.guild.id);
        await interaction.reply({
            ...buatPayloadFavoritMusik(interaction.guild.id, interaction.user.id, pemain),
            ephemeral: true
        });
        return;
    }

    const state = interaction.guild ? musicQueues.get(interaction.guild.id) : null;
    if (!state) {
        await interaction.reply({ content: 'ℹ️ Belum ada pemutar musik aktif di server ini.', ephemeral: true });
        return;
    }

    if (action === 'like') {
        try {
            await interaction.deferReply({ ephemeral: true });
            const track = state.current;
            let infoSimpan = '💜 Lagu ditandai suka.';
            if (track && interaction.guild) {
                const serverData = ambilDataServer(interaction.guild.id);
                const pemain = ambilDataPemain(serverData, interaction.user.id, interaction.guild.id);
                const exists = pemain.favoriteTracks.some(item => item.sourceUrl === track.sourceUrl);
                if (!exists) {
                    pemain.favoriteTracks.unshift({
                        title: track.title,
                        artist: track.artist,
                        sourceUrl: track.sourceUrl,
                        playUrl: track.playUrl,
                        duration: track.duration,
                        platform: track.platform
                    });
                    if (pemain.favoriteTracks.length > MAX_FAVORITE_TRACKS) {
                        pemain.favoriteTracks.length = MAX_FAVORITE_TRACKS;
                    }
                    simpanOwoState();
                    infoSimpan = `💜 **${amanUntukTeksDiscord(track.title)}** disimpan ke daftar Favorit (${pemain.favoriteTracks.length}/${MAX_FAVORITE_TRACKS})!`;
                } else {
                    infoSimpan = `💜 **${amanUntukTeksDiscord(track.title)}** sudah ada di daftar Favorit kamu.`;
                }
            }
            await interaction.message.react('💜').catch(() => {});
            await interaction.editReply(infoSimpan);
        } catch (error) {
            console.error('Gagal menambahkan reaksi suka pada lagu:', error);
            if (interaction.deferred || interaction.replied) {
                await interaction.editReply('⚠️ Lagu gagal disimpan ke favorit.').catch(() => {});
            } else {
                await interaction.reply({ content: '⚠️ Lagu gagal disimpan ke favorit.', ephemeral: true }).catch(() => {});
            }
        }
        return;
    }

    try {
        const member = await interaction.guild.members.fetch(interaction.user.id);
        const voiceChannelId = state.connection?.joinConfig.channelId;
        if (!voiceChannelId || member.voice.channelId !== voiceChannelId) {
            await interaction.reply({
                content: '🔊 Kamu harus berada di voice channel yang sama dengan bot untuk mengontrol pemutar musik.',
                ephemeral: true
            });
            return;
        }

        if (action === 'volume') {
            const modal = new ModalBuilder()
                .setCustomId(`music-volume:${interaction.guild.id}`)
                .setTitle('Atur Volume')
                .addComponents(new ActionRowBuilder().addComponents(
                    new TextInputBuilder()
                        .setCustomId('volume')
                        .setLabel('Volume baru (1-100)')
                        .setStyle(TextInputStyle.Short)
                        .setMinLength(1)
                        .setMaxLength(3)
                        .setPlaceholder('70')
                        .setValue(String(Math.round(state.volume * 100)))
                        .setRequired(true)
                ));
            await interaction.showModal(modal);
            return;
        }

        await interaction.deferReply({ ephemeral: true });
        const command = action === 'pause' && state.player.state.status === AudioPlayerStatus.Paused
            ? 'resume'
            : action;
        const result = await jalankanAksiMusik(state, command);
        await perbaruiPanelMusik(state);
        await interaction.editReply(result || 'Command musik tidak dikenal.');
    } catch (error) {
        console.error(`Gagal menjalankan tombol musik ${action}:`, error);
        const response = { content: '⚠️ Kontrol musik gagal diproses. Silakan coba lagi.' };
        if (interaction.deferred || interaction.replied) await interaction.editReply(response);
        else await interaction.reply({ ...response, ephemeral: true });
    }
}

async function prosesModalVolumeMusik(interaction) {
    const state = interaction.guild ? musicQueues.get(interaction.guild.id) : null;
    if (!state || interaction.customId !== `music-volume:${interaction.guildId}`) {
        await interaction.reply({ content: 'ℹ️ Belum ada pemutar musik aktif di server ini.', ephemeral: true });
        return;
    }
    try {
        const member = await interaction.guild.members.fetch(interaction.user.id);
        const voiceChannelId = state.connection?.joinConfig.channelId;
        if (!voiceChannelId || member.voice.channelId !== voiceChannelId) {
            await interaction.reply({
                content: '🔊 Kamu harus berada di voice channel yang sama dengan bot untuk mengatur volume.',
                ephemeral: true
            });
            return;
        }
        await interaction.deferReply({ ephemeral: true });
        const volume = interaction.fields.getTextInputValue('volume');
        const result = await jalankanAksiMusik(state, 'volume', volume);
        await perbaruiPanelMusik(state);
        await interaction.editReply(result || 'Pengaturan volume tidak dikenal.');
    } catch (error) {
        console.error('Gagal mengatur volume melalui panel musik:', error);
        const response = { content: '⚠️ Pengaturan volume gagal diproses. Silakan coba lagi.' };
        if (interaction.deferred || interaction.replied) await interaction.editReply(response);
        else await interaction.reply({ ...response, ephemeral: true });
    }
}

function buatKategoriHelp(audience) {
    const categoryMeta = HELP_CATEGORY_META[audience];
    const categories = {};
    for (const [category, metadata] of Object.entries(categoryMeta)) {
        const commandLines = HELP_COMMANDS
            .filter(item => item.audience === audience && item.category === category)
            .map(item => `• ${item.usage} — ${item.description}`);
        const sections = [];
        if (commandLines.length) sections.push('**Command**\n' + commandLines.join('\n'));
        if (metadata.info) sections.push(metadata.info);
        categories[category] = {
            judul: metadata.judul,
            isi: sections.join('\n\n')
        };
    }
    return categories;
}

const kategoriHelpPublik = buatKategoriHelp('public');
const kategoriHelpAdmin = buatKategoriHelp('admin');

function buatHelpEmbed(kategori, adminMode = false) {
    const categories = adminMode ? kategoriHelpAdmin : kategoriHelpPublik;
    const halaman = categories[kategori] || categories.ringkasan || categories.moderasi;
    const posisi = Object.keys(categories).indexOf(kategori) + 1;
    const isi = halaman.isi.split('\n').map(baris => {
        const teks = baris.trim();
        return teks.startsWith('`ltn ') ? `• ${teks}` : baris;
    }).join('\n');
    return new EmbedBuilder()
        .setColor(THEME_COLOR)
        .setAuthor({ name: adminMode ? 'LTN BOT • PANDUAN ADMIN' : 'LTN BOT • PUSAT BANTUAN' })
        .setTitle(halaman.judul)
        .setDescription(isi)
        .setFooter({
            text: `${adminMode ? 'Khusus admin • ' : ''}Kategori ${posisi}/${Object.keys(categories).length} • Pilih kategori dari menu`
        })
        .setTimestamp();
}

function buatMenuHelp(userId, kategoriAktif = 'ringkasan', adminMode = false, guildId = null) {
    const labels = adminMode
        ? {
            moderasi: ['Moderasi', '🛡️ Moderasi dan izin'],
            pengaturan: ['Admin & Komunitas', '⚙️ Pengaturan server dan auto-respon'],
            voice: ['Konfigurasi Voice', '🔊 Lobby dan moderasi voice']
        }
        : {
            ringkasan: ['Panduan singkat', '📘 Cara menggunakan bot'],
            voice: ['Voice sementara', '🔊 Kelola room milikmu'],
            ekonomi: ['Ekonomi & Koleksi', '💰 Koin, profil, zoo, dan toko'],
            game: ['Mini-Game', '🎲 Permainan koin dan taruhan'],
            musik: ['Pemutar Musik', '🎵 YouTube dan Spotify'],
            confession: ['Confessions', '🤫 Chat, poll, & reply anonim']
        };
    const customId = adminMode
        ? `help-select:admin:${guildId}:${userId}`
        : `help-select:public:${userId}`;
    return [new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
            .setCustomId(customId)
            .setPlaceholder(adminMode ? 'Pilih kategori bantuan admin' : 'Pilih kategori bantuan publik')
            .addOptions(Object.entries(labels).map(([value, [label, description]]) => ({
                label,
                value,
                description,
                emoji: description.split(' ')[0],
                default: value === kategoriAktif
            })))
    )];
}

function buatModalVoice(action, roomId) {
    const formConfig = {
        name: { title: 'Ganti nama voice', label: 'Nama channel baru', placeholder: 'Contoh: Ruang Santai', required: true, maxLength: 100 },
        limit: { title: 'Atur batas anggota', label: 'Jumlah anggota (0 = tanpa batas)', placeholder: '0 sampai 99', required: true, maxLength: 2 },
        trust: { title: 'Trust anggota', label: 'ID atau mention anggota', placeholder: '@anggota atau ID Discord', required: true, maxLength: 32 },
        untrust: { title: 'Untrust anggota', label: 'ID atau mention anggota', placeholder: '@anggota atau ID Discord', required: true, maxLength: 32 },
        invite: { title: 'Undang anggota', label: 'ID atau mention anggota', placeholder: '@anggota atau ID Discord', required: true, maxLength: 32 },
        kick: { title: 'Keluarkan anggota', label: 'ID atau mention anggota', placeholder: '@anggota atau ID Discord', required: true, maxLength: 32 },
        block: { title: 'Blokir anggota', label: 'ID atau mention anggota', placeholder: '@anggota atau ID Discord', required: true, maxLength: 32 },
        unblock: { title: 'Buka blokir anggota', label: 'ID atau mention anggota', placeholder: '@anggota atau ID Discord', required: true, maxLength: 32 },
        transfer: { title: 'Transfer kepemilikan', label: 'ID atau mention anggota di room', placeholder: '@anggota atau ID Discord', required: true, maxLength: 32 },
        delete: { title: 'Hapus voice sementara', label: 'Ketik DELETE untuk konfirmasi', placeholder: 'DELETE', required: true, maxLength: 6 },
        reset: { title: 'Reset pengaturan voice', label: 'Ketik RESET untuk menghapus izin khusus', placeholder: 'RESET', required: true, maxLength: 5 }
    };
    const config = formConfig[action];
    if (!config) return null;
    const input = new TextInputBuilder()
        .setCustomId('value')
        .setLabel(config.label)
        .setStyle(TextInputStyle.Short)
        .setPlaceholder(config.placeholder)
        .setRequired(config.required)
        .setMaxLength(config.maxLength);
    return new ModalBuilder()
        .setCustomId(`tempvoice-modal:${action}:${roomId}`)
        .setTitle(config.title)
        .addComponents(new ActionRowBuilder().addComponents(input));
}

function ambilDataPemain(server, userId, guildId) {
    const uangData = economyData.servers[guildId];
    if (!Object.prototype.hasOwnProperty.call(uangData, userId)) {
        uangData[userId] = server.settings.startingBalance;
        simpanUang();
    } else if (!Number.isSafeInteger(uangData[userId]) || uangData[userId] < 0) {
        console.error(`Saldo tidak valid untuk pengguna ${userId} di server ${guildId}; saldo diatur ke 0, bukan saldo awal.`);
        uangData[userId] = 0;
        simpanUang();
    }
    if (!server.users[userId] || typeof server.users[userId] !== 'object') server.users[userId] = {};
    const pemain = server.users[userId];
    if (!pemain.zoo || typeof pemain.zoo !== 'object' || Array.isArray(pemain.zoo)) pemain.zoo = {};
    if (!pemain.inventory || typeof pemain.inventory !== 'object' || Array.isArray(pemain.inventory)) pemain.inventory = {};
    if (!Array.isArray(pemain.history)) pemain.history = [];
    if (!pemain.stats || typeof pemain.stats !== 'object' || Array.isArray(pemain.stats)) pemain.stats = {};
    if (!Number.isSafeInteger(pemain.stats.messages) || pemain.stats.messages < 0) pemain.stats.messages = 0;
    if (!Number.isSafeInteger(pemain.stats.games) || pemain.stats.games < 0) pemain.stats.games = 0;
    if (!Number.isSafeInteger(pemain.stats.hunts) || pemain.stats.hunts < 0) pemain.stats.hunts = 0;
    if (!Number.isSafeInteger(pemain.stats.works) || pemain.stats.works < 0) pemain.stats.works = 0;
    if (!Number.isSafeInteger(pemain.level) || pemain.level < 0) pemain.level = 0;
    if (!Number.isSafeInteger(pemain.xp) || pemain.xp < 0) pemain.xp = 0;
    if (!Number.isSafeInteger(pemain.lastWork) || pemain.lastWork < 0) pemain.lastWork = 0;
    if (!Number.isFinite(pemain.xpBoostUntil) || pemain.xpBoostUntil < 0) pemain.xpBoostUntil = 0;
    if (typeof pemain.rankTheme !== 'string' || !RANK_THEMES[pemain.rankTheme]) pemain.rankTheme = 'pink';
    if (!Array.isArray(pemain.unlockedThemes)) pemain.unlockedThemes = ['pink'];
    if (!pemain.unlockedThemes.includes('pink')) pemain.unlockedThemes.unshift('pink');
    if (!Array.isArray(pemain.zooDex)) {
        pemain.zooDex = Object.entries(pemain.zoo)
            .filter(([, jml]) => Number.isSafeInteger(jml) && jml > 0)
            .map(([nama]) => nama);
    }
    if (!Array.isArray(pemain.zooMilestones)) pemain.zooMilestones = [];
    if (!Number.isSafeInteger(pemain.gameWinStreak) || pemain.gameWinStreak < 0) pemain.gameWinStreak = 0;
    if (!Number.isSafeInteger(pemain.bestGameStreak) || pemain.bestGameStreak < 0) pemain.bestGameStreak = 0;
    if (!Array.isArray(pemain.favoriteTracks)) pemain.favoriteTracks = [];
    if (!Number.isFinite(pemain.lastTempVoiceXpAt) || pemain.lastTempVoiceXpAt < 0) pemain.lastTempVoiceXpAt = 0;
    if (pemain.afk !== undefined && pemain.afk !== null) {
        if (typeof pemain.afk !== 'object' || typeof pemain.afk.reason !== 'string' || !Number.isFinite(pemain.afk.since)) {
            delete pemain.afk;
        }
    }
    return pemain;
}

function simpanRiwayat(pemain, jenis, jumlah, detail = '') {
    pemain.history.push({ at: Date.now(), type: jenis, amount: jumlah, detail });
    if (pemain.history.length > 50) pemain.history.shift();
}

function catatLogMod(guildId, teks, type = null) {
    if (!Array.isArray(adminLogs[guildId])) adminLogs[guildId] = [];
    const match = teks.match(/(kick|timeout|clear|filter|laporan)/i);
    adminLogs[guildId].push({ at: Date.now(), type: type || match?.[1]?.toLowerCase() || 'moderasi', text: teks });
    if (adminLogs[guildId].length > 500) adminLogs[guildId].splice(0, adminLogs[guildId].length - 500);
    simpanAdminLogs();

    const channelId = modLogConfig[guildId];
    if (!channelId) return;
    const channel = client.channels.cache.get(channelId);
    if (!channel || !channel.isTextBased()) return;
    channel.send(teks).catch(error => console.error('Gagal mengirim log moderasi:', error));
}

function parseDurasi(teks) {
    const cocok = /^(\d+)(s|m|h|d)$/i.exec(teks || '');
    if (!cocok) return null;
    const faktor = { s: 1000, m: 60000, h: 3600000, d: 86400000 }[cocok[2].toLowerCase()];
    const milidetik = Number(cocok[1]) * faktor;
    return Number.isSafeInteger(milidetik) && milidetik > 0 ? milidetik : null;
}

function formatTemplate(teks, member) {
    return teks
        .replace(/\{user\}/g, `${member}`)
        .replace(/\{username\}/g, member.user.username)
        .replace(/\{server\}/g, member.guild.name)
        .replace(/\{memberCount\}/g, `${member.guild.memberCount}`);
}

async function buatPesanMember(member, settings, event) {
    const isWelcome = event === 'welcome';
    const template = settings[`${event}Message`] || (isWelcome
        ? 'Selamat datang {user} di **{server}**! Kamu adalah anggota ke-{memberCount}.'
        : '{username} telah meninggalkan **{server}**. Saat ini ada {memberCount} anggota.');
    const image = await buatGambarWelcome(member, event);
    const attachment = new AttachmentBuilder(image, { name: 'member-card.png' });
    const embed = new EmbedBuilder()
        .setColor(THEME_COLOR)
        .setDescription(formatTemplate(template, member))
        .setImage('attachment://member-card.png');

    return {
        embeds: [embed],
        files: [attachment],
        allowedMentions: isWelcome
            ? { parse: [], users: [member.id] }
            : { parse: [] }
    };
}

function embedPengumuman(guildName, authorName, isi) {
    return new EmbedBuilder()
        .setColor(THEME_COLOR)
        .setTitle(`📢 Pengumuman — ${guildName}`.slice(0, 256))
        .setDescription(isi.slice(0, 4000))
        .setAuthor({ name: authorName.slice(0, 256) })
        .setTimestamp();
}

function jadwalkanPengumuman(job) {
    const sisa = job.runAt - Date.now();
    if (sisa <= 0) {
        void kirimJadwalPengumuman(job);
        return;
    }
    const timer = setTimeout(() => {
        scheduleTimers.delete(job.id);
        if (job.runAt - Date.now() > 0) jadwalkanPengumuman(job);
        else void kirimJadwalPengumuman(job);
    }, Math.min(sisa, 2147480000));
    scheduleTimers.set(job.id, timer);
}

async function kirimJadwalPengumuman(job) {
    const channel = await client.channels.fetch(job.channelId).catch(error => {
        console.error('Gagal mencari channel jadwal pengumuman:', error);
        return null;
    });
    if (!channel || !channel.isTextBased()) {
        console.error(`Channel jadwal pengumuman ${job.channelId} tidak tersedia.`);
        adminSchedules.jobs = adminSchedules.jobs.filter(item => item.id !== job.id);
        simpanAdminSchedules();
        return;
    }
    try {
        await channel.send({
            embeds: [embedPengumuman(job.guildName, `Dijadwalkan oleh ${job.authorTag}`, job.content)],
            allowedMentions: { parse: [] }
        });
        adminSchedules.jobs = adminSchedules.jobs.filter(item => item.id !== job.id);
        simpanAdminSchedules();
    } catch (error) {
        console.error('Gagal mengirim pengumuman terjadwal:', error);
        job.attempts = (job.attempts || 0) + 1;
        if (job.attempts >= 3) {
            adminSchedules.jobs = adminSchedules.jobs.filter(item => item.id !== job.id);
            simpanAdminSchedules();
            console.error(`Jadwal pengumuman ${job.id} dibatalkan setelah 3 kegagalan.`);
            return;
        }
        job.runAt = Date.now() + 60000;
        simpanAdminSchedules();
        jadwalkanPengumuman(job);
    }
}

function pulihkanJadwalPengumuman() {
    if (!Array.isArray(adminSchedules.jobs)) adminSchedules.jobs = [];
    for (const job of adminSchedules.jobs) jadwalkanPengumuman(job);
}

// ==========================================
// STATUS BOT, OPTIMASI RAM YUELHOST, AFK & REMINDER
// ==========================================
function formatUptimeBot(ms) {
    const totalDetik = Math.max(0, Math.floor((ms || 0) / 1000));
    const hari = Math.floor(totalDetik / 86400);
    const jam = Math.floor((totalDetik % 86400) / 3600);
    const menit = Math.floor((totalDetik % 3600) / 60);
    const detik = totalDetik % 60;
    const bagian = [];
    if (hari > 0) bagian.push(`${hari}h`);
    if (jam > 0 || hari > 0) bagian.push(`${jam}j`);
    if (menit > 0 || jam > 0 || hari > 0) bagian.push(`${menit}m`);
    bagian.push(`${detik}d`);
    return bagian.join(' ');
}

function formatDurasiSingkat(ms) {
    const totalDetik = Math.max(1, Math.floor((ms || 0) / 1000));
    const hari = Math.floor(totalDetik / 86400);
    const jam = Math.floor((totalDetik % 86400) / 3600);
    const menit = Math.floor((totalDetik % 3600) / 60);
    const detik = totalDetik % 60;
    if (hari > 0) return `${hari} hari ${jam} jam`;
    if (jam > 0) return `${jam} jam ${menit} menit`;
    if (menit > 0) return `${menit} menit ${detik} detik`;
    return `${detik} detik`;
}

function formatUkuranMb(bytes) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function hitungStatistikCacheDiscord() {
    let cachedMessages = 0;
    for (const ch of client.channels.cache.values()) {
        if (ch?.messages?.cache) cachedMessages += ch.messages.cache.size;
    }
    return {
        guilds: client.guilds.cache.size,
        users: client.users.cache.size,
        channels: client.channels.cache.size,
        messages: cachedMessages
    };
}

function optimasiMemoriDanDisk() {
    const memSebelum = process.memoryUsage().rss;
    const sekarang = Date.now();
    let prunedItems = 0;

    if (typeof client.sweepMessages === 'function') {
        try {
            prunedItems += client.sweepMessages(900) || 0;
        } catch (error) {
            console.error('Gagal menyapu cache pesan Discord:', error);
        }
    }

    for (const [kunci, waktu] of mentionBotCooldowns.entries()) {
        if (sekarang - waktu >= COOLDOWN_MENTION_BOT) {
            mentionBotCooldowns.delete(kunci);
            prunedItems++;
        }
    }
    for (const [kunci, waktu] of afkNotifCooldowns.entries()) {
        if (sekarang - waktu >= COOLDOWN_AFK_NOTIF) {
            afkNotifCooldowns.delete(kunci);
            prunedItems++;
        }
    }
    for (const [shiftId, shift] of activeWorkShifts.entries()) {
        if (!shift || shift.resolved || sekarang - Number(shift.createdAt || 0) > 120_000) {
            if (shift?.timeout) clearTimeout(shift.timeout);
            activeWorkShifts.delete(shiftId);
            prunedItems++;
        }
    }

    let logsDiubah = false;
    for (const [gid, entries] of Object.entries(adminLogs)) {
        if (Array.isArray(entries) && entries.length > 300) {
            const selisih = entries.length - 300;
            entries.splice(0, selisih);
            prunedItems += selisih;
            logsDiubah = true;
        } else if (!Array.isArray(entries)) {
            delete adminLogs[gid];
            logsDiubah = true;
        }
    }
    if (logsDiubah) simpanAdminLogs();

    let stateDiubah = false;
    const batasGiveawayLama = 30 * 86400 * 1000;
    for (const server of Object.values(owoState.servers || {})) {
        if (server?.giveaways && typeof server.giveaways === 'object') {
            const endedGiveaways = Object.entries(server.giveaways)
                .filter(([, gw]) => gw && gw.ended && Number.isFinite(gw.endedAt))
                .sort((a, b) => (b[1].endedAt || 0) - (a[1].endedAt || 0));
            for (let i = 0; i < endedGiveaways.length; i++) {
                const [gwId, gw] = endedGiveaways[i];
                if (i >= 20 || sekarang - gw.endedAt > batasGiveawayLama) {
                    delete server.giveaways[gwId];
                    prunedItems++;
                    stateDiubah = true;
                }
            }
        }
    }
    if (stateDiubah) simpanOwoState();

    if (typeof globalThis !== 'undefined' && typeof globalThis.gc === 'function') {
        try {
            globalThis.gc();
        } catch {
            // Abaikan jika GC tidak diekspos
        }
    }

    const memSesudah = process.memoryUsage().rss;
    return {
        prunedItems,
        rssBeforeMb: (memSebelum / (1024 * 1024)).toFixed(1),
        rssAfterMb: (memSesudah / (1024 * 1024)).toFixed(1)
    };
}

function buatPayloadStatusBot() {
    const mem = process.memoryUsage();
    const pingMs = Math.max(0, Math.round(client.ws.ping));
    const totalGuilds = client.guilds.cache.size;
    const totalMembers = [...client.guilds.cache.values()].reduce((total, g) => total + (g.memberCount || 0), 0);
    const embed = new EmbedBuilder()
        .setColor(THEME_COLOR)
        .setAuthor({
            name: 'Little Nook • Status Bot',
            iconURL: client.user?.displayAvatarURL({ size: 256 })
        })
        .setDescription('Ringkasan kondisi bot dan performa server secara real-time.')
        .addFields(
            { name: '📡 Latency', value: `\`${pingMs}ms\``, inline: true },
            { name: '⏱️ Uptime', value: `\`${formatUptimeBot(client.uptime)}\``, inline: true },
            { name: '🌐 Jangkauan', value: `**${totalGuilds}** server • **${formatUang(totalMembers)}** anggota`, inline: true },
            { name: '🧠 RAM (RSS)', value: `\`${formatUkuranMb(mem.rss)}\``, inline: true },
            { name: '📦 Heap Used', value: `\`${formatUkuranMb(mem.heapUsed)} / ${formatUkuranMb(mem.heapTotal)}\``, inline: true },
            { name: '⚙️ Runtime', value: `\`Node ${process.version}\``, inline: true }
        )
        .setFooter({ text: 'Hosting Node.js • Optimasi cache & penyimpanan aktif' })
        .setTimestamp();

    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId('status:refresh')
            .setLabel('Refresh')
            .setEmoji('🔄')
            .setStyle(ButtonStyle.Primary),
        new ButtonBuilder()
            .setCustomId('status:reminders')
            .setLabel('Reminder Saya')
            .setEmoji('⏰')
            .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
            .setCustomId('status:owner-health')
            .setLabel('Kesehatan Owner')
            .setEmoji('🛠️')
            .setStyle(ButtonStyle.Secondary)
    );
    return { embeds: [embed], components: [row] };
}

function buatPayloadKesehatanOwner({ note = null } = {}) {
    const mem = process.memoryUsage();
    const cacheStats = hitungStatistikCacheDiscord();
    const pingMs = Math.max(0, Math.round(client.ws.ping));
    const totalReminders = Array.isArray(adminSchedules.reminders) ? adminSchedules.reminders.length : 0;
    const totalAnnounceJobs = Array.isArray(adminSchedules.jobs) ? adminSchedules.jobs.length : 0;
    let dirtyStores = 0;
    let diskBytesTotal = 0;
    for (const store of jsonStoreRegistry.values()) {
        if (store.dirty || store.pendingAgain) dirtyStores++;
        try {
            if (fs.existsSync(store.path)) diskBytesTotal += fs.statSync(store.path).size;
        } catch {
            // Abaikan jika file sedang di-rename
        }
    }

    const embed = new EmbedBuilder()
        .setColor(THEME_COLOR)
        .setTitle('🛠️ Panel Kesehatan Bot (Owner)')
        .setDescription(note ? `> ${note}\n\nPantauan resource Node.js Yuelhost, cache memori, dan penyimpanan async.` : 'Pantauan resource Node.js Yuelhost, cache memori, dan penyimpanan async.')
        .addFields(
            {
                name: '🧠 Memori Proses',
                value: `RSS: \`${formatUkuranMb(mem.rss)}\`\nHeap: \`${formatUkuranMb(mem.heapUsed)} / ${formatUkuranMb(mem.heapTotal)}\`\nExternal: \`${formatUkuranMb(mem.external)}\``,
                inline: true
            },
            {
                name: '🗂️ Cache Discord',
                value: `Guild: **${cacheStats.guilds}**\nUser: **${cacheStats.users}**\nChannel: **${cacheStats.channels}**\nPesan RAM: **${cacheStats.messages}**`,
                inline: true
            },
            {
                name: '⏱️ Timer & Penyimpanan',
                value: `Ping: \`${pingMs}ms\` • Uptime: \`${formatUptimeBot(client.uptime)}\`\nGiveaway: **${giveawayTimers.size}** • Jadwal: **${totalAnnounceJobs}** • Reminder: **${totalReminders}**\nStore dirty: **${dirtyStores}** • Total JSON: \`${(diskBytesTotal / 1024).toFixed(1)} KB\``,
                inline: false
            }
        )
        .setTimestamp();

    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId('ownerhealth:refresh')
            .setLabel('Refresh')
            .setEmoji('🔄')
            .setStyle(ButtonStyle.Primary),
        new ButtonBuilder()
            .setCustomId('ownerhealth:flush')
            .setLabel('Flush Simpan Data')
            .setEmoji('💾')
            .setStyle(ButtonStyle.Success),
        new ButtonBuilder()
            .setCustomId('ownerhealth:prune')
            .setLabel('Bersihkan Cache & Prune')
            .setEmoji('🧹')
            .setStyle(ButtonStyle.Secondary)
    );
    return { embeds: [embed], components: [row] };
}

function ambilDaftarReminderAktif(userId) {
    if (!Array.isArray(adminSchedules.reminders)) adminSchedules.reminders = [];
    return adminSchedules.reminders
        .filter(item => item && item.userId === userId)
        .sort((a, b) => a.remindAt - b.remindAt);
}

function hapusTimerReminder(reminderId) {
    const existing = reminderTimers.get(reminderId);
    if (existing) {
        clearTimeout(existing);
        reminderTimers.delete(reminderId);
    }
}

function jadwalkanReminder(reminder) {
    if (!reminder || !reminder.id) return;
    hapusTimerReminder(reminder.id);
    const sisa = reminder.remindAt - Date.now();
    if (sisa <= 0) {
        void kirimReminder(reminder);
        return;
    }
    const timer = setTimeout(() => {
        reminderTimers.delete(reminder.id);
        if (reminder.remindAt - Date.now() > 0) jadwalkanReminder(reminder);
        else void kirimReminder(reminder);
    }, Math.min(sisa, 2147480000));
    if (typeof timer.unref === 'function') timer.unref();
    reminderTimers.set(reminder.id, timer);
}

async function kirimReminder(reminder) {
    hapusTimerReminder(reminder.id);
    if (!Array.isArray(adminSchedules.reminders)) adminSchedules.reminders = [];
    const masihAda = adminSchedules.reminders.some(item => item && item.id === reminder.id);
    if (!masihAda) return;

    adminSchedules.reminders = adminSchedules.reminders.filter(item => item && item.id !== reminder.id);
    simpanAdminSchedules();

    const reminderEmbed = new EmbedBuilder()
        .setColor(THEME_COLOR)
        .setTitle('⏰ Pengingat Waktunya Tiba!')
        .setDescription(reminder.message.slice(0, 1800))
        .addFields(
            { name: 'Dibuat', value: `<t:${Math.floor((reminder.createdAt || Date.now()) / 1000)}:R>`, inline: true }
        )
        .setTimestamp();
    const snoozeRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId('reminder:snooze:10m')
            .setLabel('Tunda 10 Menit')
            .setEmoji('💤')
            .setStyle(ButtonStyle.Secondary)
    );

    try {
        const user = await client.users.fetch(reminder.userId);
        await kirimDenganRetry(
            () => user.send({ embeds: [reminderEmbed], components: [snoozeRow] }),
            { maxAttempts: 2, label: `DM Reminder ${reminder.id}` }
        );
        return;
    } catch {
        // Fallback ke channel asal jika DM pengguna dikunci
    }

    if (reminder.channelId) {
        const channel = await client.channels.fetch(reminder.channelId).catch(() => null);
        if (channel?.isTextBased() && typeof channel.send === 'function') {
            await kirimDenganRetry(() => channel.send({
                content: `⏰ <@${reminder.userId}>, ini pengingatmu:`,
                embeds: [reminderEmbed],
                components: [snoozeRow],
                allowedMentions: { users: [reminder.userId] }
            }), { maxAttempts: 2, label: `Channel Reminder ${reminder.id}` }).catch(err => {
                console.error(`Gagal mengirim reminder ${reminder.id}:`, err);
            });
        }
    }
}

function pulihkanJadwalReminder() {
    if (!Array.isArray(adminSchedules.reminders)) adminSchedules.reminders = [];
    for (const reminder of adminSchedules.reminders) {
        if (reminder && reminder.id && reminder.userId) jadwalkanReminder(reminder);
    }
}

function buatReminderBaru({ userId, guildId, channelId, durasiText, messageText }) {
    const durasiMs = parseDurasi(durasiText);
    if (!durasiMs || durasiMs < 10_000 || durasiMs > 30 * 86400_000) {
        return { ok: false, error: 'Durasi pengingat harus antara `10s` sampai `30d` (contoh: `15m`, `2h`, `1d`).' };
    }
    const cleanMsg = (messageText || '').trim().slice(0, 500);
    if (!cleanMsg) {
        return { ok: false, error: 'Masukkan isi pesan pengingat terlebih dahulu.' };
    }
    const aktif = ambilDaftarReminderAktif(userId);
    if (aktif.length >= MAX_ACTIVE_REMINDERS_PER_USER) {
        return { ok: false, error: `Batas maksimal adalah ${MAX_ACTIVE_REMINDERS_PER_USER} reminder aktif per pengguna. Hapus salah satu dari panel terlebih dahulu.` };
    }
    const sekarang = Date.now();
    const reminder = {
        id: `${sekarang.toString(36)}${Math.random().toString(36).slice(2, 6)}`,
        userId,
        guildId: guildId || null,
        channelId: channelId || null,
        message: cleanMsg,
        remindAt: sekarang + durasiMs,
        createdAt: sekarang
    };
    adminSchedules.reminders.push(reminder);
    simpanAdminSchedules();
    jadwalkanReminder(reminder);
    return { ok: true, reminder };
}

function buatPayloadPanelReminder(userId, guildId = 'dm') {
    const daftar = ambilDaftarReminderAktif(userId);
    const deskripsi = daftar.length
        ? daftar.map((item, idx) => {
            const unix = Math.floor(item.remindAt / 1000);
            const ringkas = amanUntukTeksDiscord(item.message.replace(/\s+/g, ' ').slice(0, 80));
            return `**${idx + 1}.** <t:${unix}:R> (<t:${unix}:t>) — ${ringkas}`;
        }).join('\n')
        : 'Belum ada pengingat aktif. Tekan **Buat Reminder** di bawah untuk menambah pengingat baru.';

    const embed = new EmbedBuilder()
        .setColor(THEME_COLOR)
        .setTitle('⏰ Panel Pengingat Pribadi')
        .setDescription(deskripsi.slice(0, 3800))
        .setFooter({ text: `${daftar.length}/${MAX_ACTIVE_REMINDERS_PER_USER} pengingat aktif • Dikirim ke DM (atau channel ini jika DM terkunci)` })
        .setTimestamp();

    const rows = [
        new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setCustomId(`reminder:open-modal:${guildId || 'dm'}:${userId}`)
                .setLabel('Buat Reminder')
                .setEmoji('➕')
                .setStyle(ButtonStyle.Primary),
            new ButtonBuilder()
                .setCustomId(`reminder:refresh:${guildId || 'dm'}:${userId}`)
                .setLabel('Refresh')
                .setEmoji('🔄')
                .setStyle(ButtonStyle.Secondary)
        )
    ];

    if (daftar.length > 0) {
        rows.push(new ActionRowBuilder().addComponents(
            new StringSelectMenuBuilder()
                .setCustomId(`reminder:delete:${guildId || 'dm'}:${userId}`)
                .setPlaceholder('Pilih pengingat yang ingin dibatalkan...')
                .addOptions(daftar.slice(0, 10).map((item, idx) => ({
                    label: `${idx + 1}. ${item.message.replace(/\s+/g, ' ').slice(0, 75)}`,
                    value: item.id,
                    description: `Jatuh tempo ${new Date(item.remindAt).toLocaleString('id-ID')}`.slice(0, 100),
                    emoji: '🗑️'
                })))
        ));
    }

    return { embeds: [embed], components: rows };
}

function buatModalReminder(guildId = 'dm') {
    const durationInput = new TextInputBuilder()
        .setCustomId('duration')
        .setLabel('Durasi (contoh: 10m, 2h, 1d)')
        .setStyle(TextInputStyle.Short)
        .setPlaceholder('30m')
        .setRequired(true)
        .setMaxLength(15);
    const messageInput = new TextInputBuilder()
        .setCustomId('message')
        .setLabel('Pesan pengingat')
        .setStyle(TextInputStyle.Paragraph)
        .setPlaceholder('Contoh: Klaim daily & cek tugas')
        .setRequired(true)
        .setMaxLength(500);
    return new ModalBuilder()
        .setCustomId(`reminder-modal:create:${guildId || 'dm'}`)
        .setTitle('Buat Pengingat Baru')
        .addComponents(
            new ActionRowBuilder().addComponents(durationInput),
            new ActionRowBuilder().addComponents(messageInput)
        );
}

function parseJumlah(input, saldo) {
    if (typeof input !== 'string') return null;
    if (input.toLowerCase() === 'all') return saldo > 0 ? saldo : null;
    if (!/^(?:\d+|\d{1,3}(?:\.\d{3})+)$/.test(input)) return null;
    const jumlah = Number(input.replace(/\./g, ''));
    return Number.isSafeInteger(jumlah) && jumlah > 0 ? jumlah : null;
}

const HEWAN = [
    { nama: 'Kelinci', kelangkaan: 'Common', nilai: 100, bobot: 40 },
    { nama: 'Rubah', kelangkaan: 'Common', nilai: 150, bobot: 30 },
    { nama: 'Rusa', kelangkaan: 'Uncommon', nilai: 300, bobot: 15 },
    { nama: 'Serigala', kelangkaan: 'Rare', nilai: 600, bobot: 8 },
    { nama: 'Panda', kelangkaan: 'Epic', nilai: 1200, bobot: 4 },
    { nama: 'Naga', kelangkaan: 'Legendary', nilai: 3000, bobot: 2 },
    { nama: 'Phoenix', kelangkaan: 'Mythical', nilai: 10000, bobot: 1 }
];

const ITEM_TOKO = {
    umpan: { nama: 'Umpan Hoki', emoji: '🪤', harga: 500, deskripsi: 'Meningkatkan peluang menemukan hewan langka pada perburuan berikutnya.' },
    xpboost: { nama: 'Booster XP 2x', emoji: '⚡', harga: 15000, deskripsi: 'Menggandakan semua perolehan EXP (chat, work, voice) selama 1 jam.' },
    peti: { nama: 'Peti Misteri', emoji: '🎁', harga: 25000, deskripsi: 'Buka untuk hadiah acak: 10.000–75.000 koin, Umpan Hoki, atau Booster XP.' },
    streakshield: { nama: 'Pelindung Streak', emoji: '🛡️', harga: 10000, deskripsi: 'Otomatis melindungi Daily Streak agar tidak tereset saat terlewat 1 hari.' }
};

const RANK_THEMES = Object.freeze({
    pink: {
        id: 'pink',
        name: 'Default Pink',
        emoji: '🩷',
        price: 0,
        accent: '#fd4ddf',
        accentLight: '#ff94ef',
        border: 'rgba(253, 77, 223, 0.5)',
        badgeBorder: 'rgba(253, 77, 223, 0.6)',
        glow1: 'rgba(253, 77, 223, 0.28)',
        glow2: 'rgba(139, 92, 246, 0.24)',
        bg1: '#10121c',
        bg2: '#19172a',
        bg3: '#22152d',
        chipBg: 'rgba(253, 77, 223, 0.16)',
        chipBorder: 'rgba(253, 77, 223, 0.45)',
        chipText: '#f9a8f0',
        badgeText: '#120f1d'
    },
    cyan: {
        id: 'cyan',
        name: 'Cyber Cyan',
        emoji: '🩵',
        price: 20000,
        accent: '#38bdf8',
        accentLight: '#7dd3fc',
        border: 'rgba(56, 189, 248, 0.55)',
        badgeBorder: 'rgba(56, 189, 248, 0.65)',
        glow1: 'rgba(56, 189, 248, 0.28)',
        glow2: 'rgba(59, 130, 246, 0.24)',
        bg1: '#0b1320',
        bg2: '#0f1c2e',
        bg3: '#13243b',
        chipBg: 'rgba(56, 189, 248, 0.16)',
        chipBorder: 'rgba(56, 189, 248, 0.45)',
        chipText: '#bae6fd',
        badgeText: '#082f49'
    },
    emerald: {
        id: 'emerald',
        name: 'Emerald Forest',
        emoji: '💚',
        price: 25000,
        accent: '#2ecc71',
        accentLight: '#6ee7b7',
        border: 'rgba(46, 204, 113, 0.55)',
        badgeBorder: 'rgba(46, 204, 113, 0.65)',
        glow1: 'rgba(46, 204, 113, 0.26)',
        glow2: 'rgba(16, 185, 129, 0.22)',
        bg1: '#0c1814',
        bg2: '#10241d',
        bg3: '#132d23',
        chipBg: 'rgba(46, 204, 113, 0.16)',
        chipBorder: 'rgba(46, 204, 113, 0.45)',
        chipText: '#a7f3d0',
        badgeText: '#052e16'
    },
    sunset: {
        id: 'sunset',
        name: 'Crimson Sunset',
        emoji: '🧡',
        price: 30000,
        accent: '#f97316',
        accentLight: '#fdba74',
        border: 'rgba(249, 115, 22, 0.55)',
        badgeBorder: 'rgba(249, 115, 22, 0.65)',
        glow1: 'rgba(249, 115, 22, 0.28)',
        glow2: 'rgba(239, 68, 68, 0.24)',
        bg1: '#1c1012',
        bg2: '#291518',
        bg3: '#311a14',
        chipBg: 'rgba(249, 115, 22, 0.16)',
        chipBorder: 'rgba(249, 115, 22, 0.45)',
        chipText: '#fed7aa',
        badgeText: '#431407'
    },
    amethyst: {
        id: 'amethyst',
        name: 'Royal Amethyst',
        emoji: '💜',
        price: 40000,
        accent: '#a855f7',
        accentLight: '#d8b4fe',
        border: 'rgba(168, 85, 247, 0.55)',
        badgeBorder: 'rgba(168, 85, 247, 0.65)',
        glow1: 'rgba(168, 85, 247, 0.28)',
        glow2: 'rgba(236, 72, 153, 0.22)',
        bg1: '#140f24',
        bg2: '#1d1433',
        bg3: '#26183d',
        chipBg: 'rgba(168, 85, 247, 0.16)',
        chipBorder: 'rgba(168, 85, 247, 0.45)',
        chipText: '#e9d5ff',
        badgeText: '#2e1065'
    },
    gold: {
        id: 'gold',
        name: 'Golden Prestige',
        emoji: '💛',
        price: 75000,
        accent: '#facc15',
        accentLight: '#fde047',
        border: 'rgba(250, 204, 21, 0.55)',
        badgeBorder: 'rgba(250, 204, 21, 0.65)',
        glow1: 'rgba(250, 204, 21, 0.26)',
        glow2: 'rgba(245, 158, 11, 0.22)',
        bg1: '#1a150b',
        bg2: '#261e0e',
        bg3: '#2d2310',
        chipBg: 'rgba(250, 204, 21, 0.16)',
        chipBorder: 'rgba(250, 204, 21, 0.45)',
        chipText: '#fef08a',
        badgeText: '#422006'
    }
});

const DAILY_QUEST_DEFS = Object.freeze([
    { id: 'chat', nama: 'Obrolan Aktif', emoji: '💬', deskripsi: 'Kirim 5 pesan ber-EXP hari ini', target: 5, coinReward: 5000, xpReward: 40 },
    { id: 'work', nama: 'Pekerja Rajin', emoji: '💼', deskripsi: 'Selesaikan 2× shift kerja hari ini', target: 2, coinReward: 12000, xpReward: 60 },
    { id: 'activity', nama: 'Penjelajah Server', emoji: '🎲', deskripsi: 'Lakukan 2× hunt atau mini-game hari ini', target: 2, coinReward: 8000, xpReward: 50 }
]);
const QUEST_ALL_BONUS_COINS = 15000;
const QUEST_ALL_BONUS_XP = 80;

function ambilTanggalHariIniWib() {
    return new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
}

function ambilQuestHarian(pemain) {
    const todayKey = ambilTanggalHariIniWib();
    if (!pemain.dailyQuest || typeof pemain.dailyQuest !== 'object' || pemain.dailyQuest.dateKey !== todayKey) {
        pemain.dailyQuest = {
            dateKey: todayKey,
            progress: { chat: 0, work: 0, activity: 0 },
            claimed: { chat: false, work: false, activity: false },
            bonusClaimed: false
        };
    }
    if (!pemain.dailyQuest.progress || typeof pemain.dailyQuest.progress !== 'object') {
        pemain.dailyQuest.progress = { chat: 0, work: 0, activity: 0 };
    }
    if (!pemain.dailyQuest.claimed || typeof pemain.dailyQuest.claimed !== 'object') {
        pemain.dailyQuest.claimed = { chat: false, work: false, activity: false };
    }
    return pemain.dailyQuest;
}

function catatProgresQuest(pemain, questId, jumlah = 1) {
    if (!pemain) return;
    const quest = ambilQuestHarian(pemain);
    const def = DAILY_QUEST_DEFS.find(q => q.id === questId);
    if (!def) return;
    const sekarang = Number(quest.progress[questId] || 0);
    if (sekarang >= def.target) return;
    quest.progress[questId] = Math.min(def.target, sekarang + jumlah);
    simpanOwoState();
}

function buatPayloadQuest(guildId, userId, pemain, note = null) {
    const quest = ambilQuestHarian(pemain);
    let adaYangBisaDiklaim = false;
    let semuaSelesai = true;

    const lines = DAILY_QUEST_DEFS.map(def => {
        const prog = Math.min(def.target, Number(quest.progress[def.id] || 0));
        const sudahKlaim = Boolean(quest.claimed[def.id]);
        const selesai = prog >= def.target;
        if (!selesai) semuaSelesai = false;
        if (selesai && !sudahKlaim) adaYangBisaDiklaim = true;
        const barTerisi = Math.round((prog / def.target) * 6);
        const bar = `${'🟩'.repeat(barTerisi)}${'⬛'.repeat(6 - barTerisi)}`;
        const statusIcon = sudahKlaim ? '✅ Diklaim' : selesai ? '🎁 Siap Klaim!' : `${prog}/${def.target}`;
        return `${def.emoji} **${def.nama}** — ${statusIcon}\n${bar} • *${def.deskripsi}*\nHadiah: **+${formatUang(def.coinReward)} koin** & **+${def.xpReward} EXP**`;
    });

    const bonusSiap = semuaSelesai && !quest.bonusClaimed;
    if (bonusSiap) adaYangBisaDiklaim = true;

    const bonusText = quest.bonusClaimed
        ? '✅ **Bonus Selesai Semua Misi** sudah diklaim hari ini!'
        : bonusSiap
            ? `🌟 **BONUS SEMUA MISI SIAP!** (+${formatUang(QUEST_ALL_BONUS_COINS)} koin & +${QUEST_ALL_BONUS_XP} EXP)`
            : `🌟 Selesaikan semua 3 misi di atas untuk bonus **+${formatUang(QUEST_ALL_BONUS_COINS)} koin** & **+${QUEST_ALL_BONUS_XP} EXP**`;

    const embed = new EmbedBuilder()
        .setColor(THEME_COLOR)
        .setTitle(`📜 Quest Harian • ${quest.dateKey} (WIB)`)
        .setDescription(`${note ? `> ${note}\n\n` : ''}${lines.join('\n\n')}\n\n${bonusText}`)
        .setFooter({ text: 'Reset otomatis pukul 00:00 WIB setiap hari' })
        .setTimestamp();

    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(`quest:claim:${guildId}:${userId}`)
            .setLabel('Klaim Semua Hadiah')
            .setEmoji('🎁')
            .setStyle(ButtonStyle.Success)
            .setDisabled(!adaYangBisaDiklaim),
        new ButtonBuilder()
            .setCustomId(`quest:refresh:${guildId}:${userId}`)
            .setLabel('Refresh')
            .setEmoji('🔄')
            .setStyle(ButtonStyle.Secondary)
    );
    return { embeds: [embed], components: [row] };
}

function buatPayloadToko(guildId, userId, serverData, pemain, uangData, note = null) {
    const saldo = uangData[userId] || 0;
    const daftarBarang = Object.entries(ITEM_TOKO)
        .map(([id, item]) => `${item.emoji} **${item.nama}** (\`${id}\`) — **${formatUang(item.harga)} koin**\n${item.deskripsi}`)
        .join('\n\n');

    const embed = new EmbedBuilder()
        .setColor(THEME_COLOR)
        .setTitle('🛒 Toko Server Little Nook')
        .setDescription(`${note ? `> ${note}\n\n` : ''}${daftarBarang}\n\n💰 Saldo kamu: **${tampilkanSaldo(userId, saldo)}**`)
        .setFooter({ text: 'Pilih item dari dropdown di bawah atau ketik ltn buy <barang> [jumlah]' })
        .setTimestamp();

    const selectRow = new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
            .setCustomId(`shop:buy:${guildId}:${userId}`)
            .setPlaceholder('Pilih item untuk dibeli (1×)...')
            .addOptions(Object.entries(ITEM_TOKO).map(([id, item]) => ({
                label: `${item.nama} — ${formatUang(item.harga)} koin`,
                value: id,
                description: item.deskripsi.slice(0, 100),
                emoji: item.emoji
            })))
    );

    const buttonRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(`shop:inv:${guildId}:${userId}`)
            .setLabel('Buka Tas / Inventory')
            .setEmoji('🎒')
            .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
            .setCustomId(`rank:themes:${guildId}`)
            .setLabel('Toko Tema Rank Card')
            .setEmoji('🎨')
            .setStyle(ButtonStyle.Primary)
    );

    return { embeds: [embed], components: [selectRow, buttonRow] };
}

function buatPayloadInventory(guildId, userId, pemain, note = null) {
    const inv = pemain.inventory || {};
    const items = Object.entries(inv).filter(([, jumlah]) => Number.isSafeInteger(jumlah) && jumlah > 0);
    const listText = items.length
        ? items.map(([id, jumlah]) => {
            const item = ITEM_TOKO[id];
            return `${item?.emoji || '📦'} **${item?.nama || id}** (\`${id}\`) × **${formatUang(jumlah)}**`;
        }).join('\n')
        : 'Tas kamu masih kosong. Buka `ltn shop` untuk membeli item & booster!';

    const now = Date.now();
    const buffs = [];
    if (pemain.huntBoost) buffs.push('🪤 Umpan Hoki (aktif untuk 1× berburu)');
    if (Number(pemain.xpBoostUntil || 0) > now) {
        buffs.push(`⚡ Booster XP 2x (berakhir <t:${Math.floor(pemain.xpBoostUntil / 1000)}:R>)`);
    }
    if ((inv.streakshield || 0) > 0) buffs.push(`🛡️ Pelindung Streak ×${inv.streakshield} (otomatis aktif saat daily)`);

    const embed = new EmbedBuilder()
        .setColor(THEME_COLOR)
        .setTitle('🎒 Inventory & Booster Aktif')
        .setDescription(`${note ? `> ${note}\n\n` : ''}${listText}\n\n**Status Buff Aktif:**\n${buffs.length ? buffs.join('\n') : '• Belum ada booster aktif'}`)
        .setTimestamp();

    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(`inv:use:xpboost:${guildId}:${userId}`)
            .setLabel(`Pakai XP Boost (${inv.xpboost || 0})`)
            .setEmoji('⚡')
            .setStyle(ButtonStyle.Primary)
            .setDisabled((inv.xpboost || 0) < 1 || Number(pemain.xpBoostUntil || 0) > now),
        new ButtonBuilder()
            .setCustomId(`inv:use:peti:${guildId}:${userId}`)
            .setLabel(`Buka Peti (${inv.peti || 0})`)
            .setEmoji('🎁')
            .setStyle(ButtonStyle.Success)
            .setDisabled((inv.peti || 0) < 1),
        new ButtonBuilder()
            .setCustomId(`inv:use:umpan:${guildId}:${userId}`)
            .setLabel(`Pasang Umpan (${inv.umpan || 0})`)
            .setEmoji('🪤')
            .setStyle(ButtonStyle.Secondary)
            .setDisabled((inv.umpan || 0) < 1 || Boolean(pemain.huntBoost)),
        new ButtonBuilder()
            .setCustomId(`inv:refresh:${guildId}:${userId}`)
            .setLabel('Refresh')
            .setEmoji('🔄')
            .setStyle(ButtonStyle.Secondary)
    );

    return { embeds: [embed], components: [row] };
}

function pakaiItemInventory({ serverData, pemain, uangData, userId, idItem }) {
    const cleanId = (idItem || '').toLowerCase();
    if (cleanId === 'umpan') {
        if ((pemain.inventory.umpan || 0) < 1) return { ok: false, message: '❌ Kamu tidak punya Umpan Hoki. Beli di `ltn shop`.' };
        if (pemain.huntBoost) return { ok: false, message: 'ℹ️ Umpanmu sudah aktif untuk perburuan berikutnya.' };
        pemain.inventory.umpan--;
        pemain.huntBoost = true;
        simpanOwoState();
        return { ok: true, message: '🪤 **Umpan Hoki** dipasang! Peluang hewan langka meningkat pada perburuan berikutnya.' };
    }
    if (cleanId === 'xpboost') {
        if ((pemain.inventory.xpboost || 0) < 1) return { ok: false, message: '❌ Kamu tidak punya Booster XP 2x. Beli di `ltn shop`.' };
        if (Number(pemain.xpBoostUntil || 0) > Date.now()) {
            return { ok: false, message: `ℹ️ Booster XP 2x sudah aktif hingga <t:${Math.floor(pemain.xpBoostUntil / 1000)}:R>.` };
        }
        pemain.inventory.xpboost--;
        pemain.xpBoostUntil = Date.now() + 60 * 60 * 1000;
        simpanOwoState();
        return { ok: true, message: `⚡ **Booster XP 2x** aktif selama 1 jam (hingga <t:${Math.floor(pemain.xpBoostUntil / 1000)}:R>)!` };
    }
    if (cleanId === 'peti') {
        if ((pemain.inventory.peti || 0) < 1) return { ok: false, message: '❌ Kamu tidak punya Peti Misteri. Beli di `ltn shop`.' };
        pemain.inventory.peti--;
        const roll = Math.random();
        let hasilTeks = '';
        if (roll < 0.5) {
            const koin = 10000 + Math.floor(Math.random() * 30001);
            tambahSaldo(uangData, userId, koin);
            simpanRiwayat(pemain, 'peti misteri', koin, 'hadiah koin');
            hasilTeks = `🪙 **${formatUang(koin)} koin**`;
        } else if (roll < 0.75) {
            const koinBesar = 50000 + Math.floor(Math.random() * 25001);
            tambahSaldo(uangData, userId, koinBesar);
            simpanRiwayat(pemain, 'peti misteri jackpot', koinBesar, 'jackpot koin');
            hasilTeks = `💎 **JACKPOT ${formatUang(koinBesar)} koin**`;
        } else if (roll < 0.9) {
            pemain.inventory.xpboost = (pemain.inventory.xpboost || 0) + 1;
            simpanRiwayat(pemain, 'peti misteri', 0, 'Booster XP 2x');
            hasilTeks = '⚡ **1× Booster XP 2x**';
        } else {
            const bonusKoin = 15000;
            pemain.inventory.umpan = (pemain.inventory.umpan || 0) + 3;
            tambahSaldo(uangData, userId, bonusKoin);
            simpanRiwayat(pemain, 'peti misteri', bonusKoin, '3x Umpan + koin');
            hasilTeks = `🪤 **3× Umpan Hoki** + **${formatUang(bonusKoin)} koin**`;
        }
        simpanUang();
        simpanOwoState();
        return { ok: true, message: `🎁 Kamu membuka **Peti Misteri** dan mendapatkan ${hasilTeks}!` };
    }
    if (cleanId === 'streakshield') {
        return { ok: false, message: '🛡️ **Pelindung Streak** bekerja otomatis saat kamu klaim `ltn daily` jika terlewat 1 hari.' };
    }
    return { ok: false, message: '⚠️ Item tersedia untuk dipakai: `umpan`, `xpboost`, `peti`.' };
}

function buatPayloadTokoTema(guildId, userId, pemain, uangData, note = null) {
    const saldo = uangData[userId] || 0;
    const aktifId = pemain.rankTheme || 'pink';
    const unlocked = new Set(Array.isArray(pemain.unlockedThemes) ? pemain.unlockedThemes : ['pink']);
    unlocked.add('pink');

    const lines = Object.values(RANK_THEMES).map(t => {
        const dimiliki = unlocked.has(t.id);
        const badge = aktifId === t.id ? '✅ **Dipasang**' : dimiliki ? '🔓 Dimiliki' : `🪙 **${formatUang(t.price)} koin**`;
        return `${t.emoji} **${t.name}** — ${badge}`;
    }).join('\n');

    const embed = new EmbedBuilder()
        .setColor(RANK_THEMES[aktifId]?.accent || THEME_COLOR)
        .setTitle('🎨 Kustomisasi & Toko Tema Rank Card')
        .setDescription(`${note ? `> ${note}\n\n` : ''}${lines}\n\n💰 Saldo kamu: **${tampilkanSaldo(userId, saldo)}**`)
        .setFooter({ text: 'Pilih tema dari dropdown untuk membeli atau langsung memasangnya' })
        .setTimestamp();

    const row = new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
            .setCustomId(`rank:select-theme:${guildId}:${userId}`)
            .setPlaceholder('Pilih tema Rank Card...')
            .addOptions(Object.values(RANK_THEMES).map(t => {
                const dimiliki = unlocked.has(t.id);
                return {
                    label: `${t.name}${aktifId === t.id ? ' (Aktif)' : ''}`,
                    value: t.id,
                    description: dimiliki ? 'Sudah dimiliki — klik untuk pasang' : `Beli seharga ${formatUang(t.price)} koin`,
                    emoji: t.emoji,
                    default: aktifId === t.id
                };
            }))
    );

    return { embeds: [embed], components: [row] };
}

function hewanAcak(pakaiUmpan = false) {
    const hewanDenganBobot = HEWAN.map(hewan => ({
        ...hewan,
        bobot: pakaiUmpan && !['Common'].includes(hewan.kelangkaan) ? hewan.bobot * 2 : hewan.bobot
    }));
    let undian = Math.random() * hewanDenganBobot.reduce((total, hewan) => total + hewan.bobot, 0);
    for (const hewan of hewanDenganBobot) {
        undian -= hewan.bobot;
        if (undian < 0) return hewan;
    }
    return HEWAN[0];
}

const transferDashboardPending = new Map();

function buatDashboardEmbed(guildId, member, pemberitahuan = null) {
    const server = ambilDataServer(guildId);
    const pemain = ambilDataPemain(server, member.id, guildId);
    const saldo = economyData.servers[guildId][member.id] || 0;
    const jumlahHewan = Object.values(pemain.zoo).reduce(
        (total, jumlah) => total + (Number.isSafeInteger(jumlah) && jumlah > 0 ? jumlah : 0),
        0
    );
    const xpMaks = xpUntukLevel(pemain.level);
    const progres = Math.min(12, Math.floor((pemain.xp / xpMaks) * 12));
    const persentaseXp = Math.min(100, Math.floor((pemain.xp / xpMaks) * 100));
    const dailySiap = Math.max(0, (pemain.lastDaily || 0) + COOLDOWN_HARIAN - Date.now());
    const dailyStatus = dailySiap === 0
        ? `🟢 Siap diklaim • hadiah **${formatUang(server.settings.dailyReward)} koin**`
        : `Tersedia <t:${Math.ceil((Date.now() + dailySiap) / 1000)}:R>`;
    return new EmbedBuilder()
        .setColor(THEME_COLOR)
        .setAuthor({ name: `LITTLE NOOK  •  ${member.displayName}` })
        .setThumbnail(member.user.displayAvatarURL({ size: 512 }))
        .setDescription(`${pemberitahuan ? `${pemberitahuan}\n\n` : ''}Selamat datang di pusat akunmu. Pilih aksi cepat atau jelajahi halaman melalui menu.`)
        .addFields(
            { name: '💰  DOMPET', value: `**${tampilkanSaldo(member.id, saldo)}**`, inline: true },
            { name: '🎁  HADIAH HARIAN', value: dailyStatus, inline: true },
            { name: '🦒  KOLEKSI ZOO', value: `**${jumlahHewan}** hewan`, inline: true },
            { name: `⭐  LEVEL ${pemain.level}`, value: `${'🟦'.repeat(progres)}${'⬛'.repeat(12 - progres)}  **${persentaseXp}%**\n${formatUang(pemain.xp)} / ${formatUang(xpMaks)} EXP ke level berikutnya` },
            { name: '📈  AKTIVITAS', value: `🔥 Streak **${pemain.dailyStreak || 0} hari**　•　🏹 Hunt **${pemain.stats.hunts || 0}**　•　🎮 Game **${pemain.stats.games || 0}**` }
        )
        .setFooter({ text: 'PANEL PERSONAL  •  Kontrol hanya dapat digunakan olehmu' })
        .setTimestamp();
}

function buatKontrolDashboard(userId, halaman = 'dashboard') {
    const aksi = [
        ['daily', 'Klaim Daily', ButtonStyle.Success, '🎁'],
        ['work', 'Kerja', ButtonStyle.Primary, '💼'],
        ['hunt', 'Berburu', ButtonStyle.Primary, '🏹'],
        ['zoo', 'Lihat Zoo', ButtonStyle.Secondary, '🦒']
    ];
    const barisAksi = new ActionRowBuilder().addComponents(
        ...aksi.map(([id, label, style, emoji]) =>
            new ButtonBuilder()
                .setCustomId(`dashboard:${userId}:${id}`)
                .setLabel(label)
                .setEmoji(emoji)
                .setStyle(style)
        )
    );
    const menuAksi = new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
            .setCustomId(`dashboard-action:${userId}`)
            .setPlaceholder('Aksi lainnya • rank card, transfer, jual hewan, toko...')
            .addOptions(
                { label: 'Lihat Rank Card', value: 'rank', description: 'Tampilkan kartu rank bergambar kamu', emoji: '🏅' },
                { label: 'Transfer koin', value: 'transfer', description: 'Kirim koin ke anggota lain', emoji: '💸' },
                { label: 'Jual semua hewan', value: 'sell', description: 'Tukar seluruh koleksi menjadi koin', emoji: '🪙' },
                { label: 'Buka toko', value: 'shop', description: 'Lihat item yang tersedia', emoji: '🛒' },
                { label: 'Gunakan umpan', value: 'bait', description: 'Siapkan umpan untuk perburuan', emoji: '🪤' },
                { label: 'Segarkan ringkasan', value: 'refresh', description: 'Perbarui saldo dan progres akun', emoji: '🔄' }
            )
    );
    const menuHalaman = new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
            .setCustomId(`dashboard-page:${userId}`)
            .setPlaceholder('Buka halaman dashboard')
            .addOptions(
                { label: 'Ringkasan', value: 'dashboard', emoji: '🏠', default: halaman === 'dashboard' },
                { label: 'Koleksi Zoo', value: 'zoo', emoji: '🦒', default: halaman === 'zoo' },
                { label: 'Inventory', value: 'inventory', emoji: '🎒', default: halaman === 'inventory' },
                { label: 'Riwayat', value: 'history', emoji: '📜', default: halaman === 'history' },
                { label: 'Main Game', value: 'games', emoji: '🎮', default: halaman === 'games' }
            )
    );
    return [menuHalaman, barisAksi, menuAksi];
}

function buatModalJumlahTransfer(guildId, ownerId, targetId) {
    const nominal = new TextInputBuilder()
        .setCustomId('amount')
        .setLabel('Jumlah koin (contoh 1.000 atau all)')
        .setPlaceholder('1.000')
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setMaxLength(20);
    return new ModalBuilder()
        .setCustomId(`dashboard-transfer-modal:${guildId}:${ownerId}:${targetId}`)
        .setTitle('Transfer Koin')
        .addComponents(new ActionRowBuilder().addComponents(nominal));
}

function klaimDaily(server, pemain, uangData, userId) {
    const sekarang = Date.now();
    const sisaCooldown = COOLDOWN_HARIAN - (sekarang - (pemain.lastDaily || 0));
    if (sisaCooldown > 0) return { ok: false, sisaCooldown };

    const jedaDaily = sekarang - (pemain.lastDaily || 0);
    let shieldUsed = false;
    if (pemain.lastDaily > 0 && jedaDaily <= COOLDOWN_HARIAN * 2) {
        pemain.dailyStreak = Math.min((pemain.dailyStreak || 0) + 1, 14);
    } else if (pemain.lastDaily > 0 && (pemain.dailyStreak || 0) > 0 && (pemain.inventory?.streakshield || 0) >= 1) {
        pemain.inventory.streakshield--;
        pemain.dailyStreak = Math.min((pemain.dailyStreak || 0) + 1, 14);
        shieldUsed = true;
    } else {
        pemain.dailyStreak = 1;
    }
    const baseReward = server.settings.dailyReward || 100;
    const bonusPersen = Math.round(baseReward * 0.1 * (pemain.dailyStreak - 1));
    const bonusTetap = (pemain.dailyStreak - 1) * 500;
    const hadiah = baseReward + bonusPersen + bonusTetap;
    tambahSaldo(uangData, userId, hadiah);
    pemain.lastDaily = sekarang;
    simpanRiwayat(pemain, 'daily', hadiah, `streak ${pemain.dailyStreak}${shieldUsed ? ' (shield)' : ''}`);
    simpanUang();
    simpanOwoState();
    return { ok: true, hadiah, streak: pemain.dailyStreak, saldo: uangData[userId], shieldUsed };
}

const ZOO_DEX_MILESTONES = Object.freeze([
    { count: 4, coins: 10000, xp: 40, label: 'Kolektor Pemula' },
    { count: 8, coins: 35000, xp: 80, label: 'Penjaga Satwa' },
    { count: 12, coins: 100000, xp: 150, label: 'Master Ensiklopedia Zoo' }
]);

function berburu(server, pemain, guildId, userId, uangData = null) {
    const cooldown = 60 * 1000;
    const sisaCooldown = cooldown - (Date.now() - (pemain.lastHunt || 0));
    if (sisaCooldown > 0) return { ok: false, sisaCooldown };
    const pakaiUmpan = Boolean(pemain.huntBoost);
    const hewan = hewanAcak(pakaiUmpan);
    const critDouble = pakaiUmpan && Math.random() < 0.3;
    const extraHewan = critDouble ? hewanAcak(true) : null;
    pemain.huntBoost = false;
    pemain.lastHunt = Date.now();

    const tangkapan = extraHewan ? [hewan, extraHewan] : [hewan];
    const newSpecies = [];
    for (const h of tangkapan) {
        pemain.zoo[h.nama] = (pemain.zoo[h.nama] || 0) + 1;
        if (!pemain.zooDex.includes(h.nama)) {
            pemain.zooDex.push(h.nama);
            newSpecies.push(h.nama);
        }
    }

    let huntXp = pakaiUmpan ? 12 : 8;
    const milestonesHit = [];
    const targetUang = uangData || economyData?.servers?.[guildId];
    for (const ms of ZOO_DEX_MILESTONES) {
        if (pemain.zooDex.length >= ms.count && !pemain.zooMilestones.includes(ms.count)) {
            pemain.zooMilestones.push(ms.count);
            if (targetUang) {
                tambahSaldo(targetUang, userId, ms.coins);
                simpanUang();
            }
            simpanRiwayat(pemain, 'dex milestone', ms.coins, `${ms.label} (${ms.count} spesies)`);
            huntXp += ms.xp;
            milestonesHit.push(ms);
        }
    }

    pemain.stats.hunts = (pemain.stats.hunts || 0) + 1;
    catatProgresQuest(pemain, 'activity', 1);
    simpanRiwayat(pemain, 'hunt', null, tangkapan.map(h => `${h.kelangkaan}: ${h.nama}`).join(' + '));
    simpanOwoState();
    return { ok: true, hewan, extraHewan, pakaiUmpan, cooldown, huntXp, newSpecies, milestonesHit };
}

function ringkasanZoo(pemain) {
    let totalKoin = 0;
    let totalHewan = 0;
    let duplikatKoin = 0;
    let duplikatHewan = 0;
    const hewanValid = [];
    for (const [nama, jumlah] of Object.entries(pemain.zoo)) {
        const hewan = HEWAN.find(item => item.nama === nama);
        if (!hewan || !Number.isSafeInteger(jumlah) || jumlah <= 0) continue;
        const nilai = hewan.nilai * jumlah;
        if (!Number.isSafeInteger(nilai) || !Number.isSafeInteger(totalKoin + nilai) ||
            !Number.isSafeInteger(totalHewan + jumlah)) {
            return { ok: false, reason: 'overflow' };
        }
        totalKoin += nilai;
        totalHewan += jumlah;
        hewanValid.push(nama);
        if (jumlah > 1) {
            const jmlDupe = jumlah - 1;
            const nilaiDupe = hewan.nilai * jmlDupe;
            if (Number.isSafeInteger(nilaiDupe) && Number.isSafeInteger(duplikatKoin + nilaiDupe)) {
                duplikatKoin += nilaiDupe;
                duplikatHewan += jmlDupe;
            }
        }
    }
    if (!totalHewan) return { ok: false, reason: 'empty' };
    return { ok: true, totalKoin, totalHewan, duplikatKoin, duplikatHewan, hewanValid };
}

function jualZoo(pemain, uangData, userId) {
    const ringkasan = ringkasanZoo(pemain);
    if (!ringkasan.ok) return ringkasan;
    if (!saldoTidakTerbatas(userId) && !Number.isSafeInteger(uangData[userId] + ringkasan.totalKoin)) {
        return { ok: false, reason: 'saldo_limit' };
    }
    for (const nama of ringkasan.hewanValid) delete pemain.zoo[nama];
    tambahSaldo(uangData, userId, ringkasan.totalKoin);
    simpanRiwayat(pemain, 'jual hewan', ringkasan.totalKoin, `${ringkasan.totalHewan} hewan`);
    simpanUang();
    simpanOwoState();
    return { ok: true, hasilJual: ringkasan.totalKoin, hewanTerjual: ringkasan.totalHewan };
}

function jualDuplikatZoo(pemain, uangData, userId) {
    const ringkasan = ringkasanZoo(pemain);
    if (!ringkasan.ok) return ringkasan;
    if (!ringkasan.duplikatHewan) return { ok: false, reason: 'no_dupes' };
    if (!saldoTidakTerbatas(userId) && !Number.isSafeInteger(uangData[userId] + ringkasan.duplikatKoin)) {
        return { ok: false, reason: 'saldo_limit' };
    }
    for (const nama of ringkasan.hewanValid) {
        if ((pemain.zoo[nama] || 0) > 1) pemain.zoo[nama] = 1;
    }
    tambahSaldo(uangData, userId, ringkasan.duplikatKoin);
    simpanRiwayat(pemain, 'jual duplikat zoo', ringkasan.duplikatKoin, `${ringkasan.duplikatHewan} hewan`);
    simpanUang();
    simpanOwoState();
    return { ok: true, hasilJual: ringkasan.duplikatKoin, hewanTerjual: ringkasan.duplikatHewan };
}

function buatPayloadZoo(guildId, userId, member, pemain, note = null) {
    const ringkasan = ringkasanZoo(pemain);
    const koleksi = Object.entries(pemain.zoo).filter(([, jumlah]) => Number.isSafeInteger(jumlah) && jumlah > 0);
    const urutan = ['Mythical', 'Legendary', 'Epic', 'Rare', 'Uncommon', 'Common'];
    const lines = koleksi
        .sort((a, b) => {
            const ha = HEWAN.find(h => h.nama === a[0]);
            const hb = HEWAN.find(h => h.nama === b[0]);
            return urutan.indexOf(ha?.kelangkaan || 'Common') - urutan.indexOf(hb?.kelangkaan || 'Common');
        })
        .map(([nama, jumlah]) => {
            const h = HEWAN.find(item => item.nama === nama);
            return `• **${nama}** ×${formatUang(jumlah)}${h ? ` — *${h.kelangkaan}* (${formatUang(h.nilai)}/ekor)` : ''}`;
        });

    const totalHewan = ringkasan.ok ? ringkasan.totalHewan : 0;
    const totalKoin = ringkasan.ok ? ringkasan.totalKoin : 0;
    const dupeHewan = ringkasan.ok ? ringkasan.duplikatHewan : 0;
    const dupeKoin = ringkasan.ok ? ringkasan.duplikatKoin : 0;
    const umpanCount = pemain.inventory?.umpan || 0;
    const umpanStatus = pemain.huntBoost ? '🪤 Aktif' : `${umpanCount} stok`;

    const embed = new EmbedBuilder()
        .setColor(THEME_COLOR)
        .setAuthor({ name: `ZOO & BERBURU  •  ${member?.displayName || 'Pemain'}` })
        .setTitle(`🦒 Koleksi Zoo (${pemain.zooDex?.length || 0}/${HEWAN.length} Spesies)`)
        .setDescription(`${note ? `> ${note}\n\n` : ''}${lines.length ? lines.join('\n') : 'Zoo masih kosong. Tekan **🏹 Berburu** untuk mulai berburu!'}`)
        .addFields(
            { name: '📦 Total Hewan', value: `**${formatUang(totalHewan)}** (${formatUang(totalKoin)} koin)`, inline: true },
            { name: '♻️ Duplikat', value: `**${formatUang(dupeHewan)}** (${formatUang(dupeKoin)} koin)`, inline: true },
            { name: '🪤 Umpan Hoki', value: umpanStatus, inline: true }
        )
        .setFooter({ text: 'Jual Duplikat menyisakan 1 ekor tiap spesies • Pakai Umpan Hoki untuk peluang Double Catch!' })
        .setTimestamp();

    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(`zoo:hunt:${guildId}:${userId}`)
            .setLabel('Berburu')
            .setEmoji('🏹')
            .setStyle(ButtonStyle.Primary),
        new ButtonBuilder()
            .setCustomId(`zoo:bait:${guildId}:${userId}`)
            .setLabel(`Pasang Umpan (${umpanCount})`)
            .setEmoji('🪤')
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(umpanCount < 1 || Boolean(pemain.huntBoost)),
        new ButtonBuilder()
            .setCustomId(`zoo:sell-dupes:${guildId}:${userId}`)
            .setLabel('Jual Duplikat')
            .setEmoji('♻️')
            .setStyle(ButtonStyle.Success)
            .setDisabled(dupeHewan < 1),
        new ButtonBuilder()
            .setCustomId(`zoo:sell-all:${guildId}:${userId}`)
            .setLabel('Jual Semua')
            .setEmoji('💰')
            .setStyle(ButtonStyle.Danger)
            .setDisabled(totalHewan < 1),
        new ButtonBuilder()
            .setCustomId(`zoo:dex:${guildId}:${userId}`)
            .setLabel('Dex Hewan')
            .setEmoji('📖')
            .setStyle(ButtonStyle.Secondary)
    );
    return { embeds: [embed], components: [row] };
}

function buatPayloadZooDex(guildId, userId, member, pemain) {
    const dex = new Set(Array.isArray(pemain.zooDex) ? pemain.zooDex : []);
    const listText = HEWAN.map(h => {
        const opened = dex.has(h.nama);
        return `${opened ? '✅' : '❔'} **${h.nama}** — *${h.kelangkaan}* (${formatUang(h.nilai)} koin)`;
    }).join('\n');
    const msText = ZOO_DEX_MILESTONES.map(ms => {
        const done = (pemain.zooMilestones || []).includes(ms.count);
        return `${done ? '🏆' : '🔒'} **${ms.count} Spesies** (${ms.label}): +${formatUang(ms.coins)} koin & +${ms.xp} EXP`;
    }).join('\n');

    const embed = new EmbedBuilder()
        .setColor(THEME_COLOR)
        .setAuthor({ name: `ENSIKLOPEDIA ZOO  •  ${member?.displayName || 'Pemain'}` })
        .setTitle(`📖 Dex Hewan (${dex.size}/${HEWAN.length} Terbuka)`)
        .setDescription(`${listText}\n\n**🎯 Milestone Koleksi:**\n${msText}`)
        .setFooter({ text: 'Tangkap spesies baru lewat ltn hunt untuk membuka milestone otomatis!' })
        .setTimestamp();

    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(`zoo:back:${guildId}:${userId}`)
            .setLabel('Kembali ke Zoo')
            .setEmoji('⬅️')
            .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
            .setCustomId(`zoo:hunt:${guildId}:${userId}`)
            .setLabel('Berburu Sekarang')
            .setEmoji('🏹')
            .setStyle(ButtonStyle.Primary)
    );
    return { embeds: [embed], components: [row] };
}

function mulaiCooldownGame(pemain, game, cooldownMs) {
    if (!pemain.gameCooldowns || typeof pemain.gameCooldowns !== 'object' || Array.isArray(pemain.gameCooldowns)) {
        pemain.gameCooldowns = {};
    }
    const now = Date.now();
    const sisa = cooldownMs - (now - (pemain.gameCooldowns[game] || 0));
    if (sisa > 0) return sisa;
    pemain.gameCooldowns[game] = now;
    simpanOwoState();
    return 0;
}

function teksCooldownMiniGame(userId, sisaCooldown) {
    const bisaMainLagi = Math.ceil((Date.now() + sisaCooldown) / 1000);
    return `| <@${userId}> Slow down and try the command again <t:${bisaMainLagi}:R>.`;
}

function tombolMainLagi(userId, game, taruhan, pilihan = 'none') {
    const mainBtn = new ButtonBuilder()
        .setCustomId(`replay:${game}:${userId}:${taruhan}:${pilihan}:same`)
        .setLabel(game === 'hunt' ? 'Berburu Lagi' : game === 'slot' ? 'Putar Lagi' : game === 'cf' ? 'Lempar Lagi' : 'Main Lagi')
        .setEmoji(game === 'hunt' ? '🏹' : game === 'slot' ? '🎰' : game === 'cf' ? '🪙' : '🎲')
        .setStyle(ButtonStyle.Primary);

    if (game === 'hunt' || !Number.isSafeInteger(taruhan) || taruhan < 1) {
        return [new ActionRowBuilder().addComponents(mainBtn)];
    }

    const row = new ActionRowBuilder().addComponents(mainBtn);
    const halfBet = Math.max(1, Math.floor(taruhan / 2));
    if (halfBet < taruhan) {
        row.addComponents(
            new ButtonBuilder()
                .setCustomId(`replay:${game}:${userId}:${halfBet}:${pilihan}:half`)
                .setLabel(`½× (${formatUang(halfBet)})`)
                .setStyle(ButtonStyle.Secondary)
        );
    }
    const doubleBet = taruhan * 2;
    if (Number.isSafeInteger(doubleBet * MINES_MAX_PAYOUT_MULTIPLIER)) {
        row.addComponents(
            new ButtonBuilder()
                .setCustomId(`replay:${game}:${userId}:${doubleBet}:${pilihan}:double`)
                .setLabel(`2× (${formatUang(doubleBet)})`)
                .setStyle(ButtonStyle.Secondary)
        );
    }
    return [row];
}

async function selesaikanHasilMiniGame({
    member,
    pemain,
    uangData,
    userId,
    game,
    taruhan,
    menang,
    seri = false,
    payoutDasar = 0,
    detail = '',
    notifyChannel = null
}) {
    let payoutTotal = payoutDasar;
    let bonusStreakKoin = 0;
    let baseXp = 2;

    if (seri) {
        payoutTotal = taruhan;
    } else if (menang) {
        pemain.gameWinStreak = (pemain.gameWinStreak || 0) + 1;
        pemain.bestGameStreak = Math.max(pemain.bestGameStreak || 0, pemain.gameWinStreak);
        const rate = pemain.gameWinStreak >= 5 ? 0.25 : pemain.gameWinStreak >= 3 ? 0.15 : 0;
        const profitDasar = Math.max(0, payoutDasar - taruhan);
        if (rate > 0 && profitDasar > 0) {
            const calonBonus = Math.floor(profitDasar * rate);
            if (Number.isSafeInteger(payoutDasar + calonBonus) &&
                (saldoTidakTerbatas(userId) || Number.isSafeInteger((uangData[userId] || 0) + payoutDasar + calonBonus))) {
                bonusStreakKoin = calonBonus;
                payoutTotal = payoutDasar + calonBonus;
            }
        }
        baseXp = 10 + Math.min(10, pemain.gameWinStreak * 2);
    } else {
        pemain.gameWinStreak = 0;
    }

    if (payoutTotal > 0) {
        tambahSaldo(uangData, userId, payoutTotal);
    }
    const perubahanSaldo = payoutTotal - taruhan;
    pemain.stats.games = (pemain.stats.games || 0) + 1;
    catatProgresQuest(pemain, 'activity', 1);
    simpanRiwayat(
        pemain,
        game === 'cf' ? 'coinflip' : game,
        perubahanSaldo,
        bonusStreakKoin > 0 ? `${detail} (streak ${pemain.gameWinStreak}x +${formatUang(bonusStreakKoin)})` : detail
    );
    simpanUang();
    simpanOwoState();

    const xpRes = await tambahXpPemain(member, pemain, baseXp, notifyChannel);
    const streakNote = menang && pemain.gameWinStreak >= 2
        ? `\n🔥 Win Streak **${pemain.gameWinStreak}×**${bonusStreakKoin > 0 ? ` (+**${formatUang(bonusStreakKoin)} koin** bonus streak!)` : ''}`
        : '';
    const xpNote = xpRes.xpDiterima > 0 ? ` • ⭐ **+${xpRes.xpDiterima} EXP**` : '';
    return {
        payoutTotal,
        bonusStreakKoin,
        streak: pemain.gameWinStreak,
        bestStreak: pemain.bestGameStreak,
        perubahanSaldo,
        xpDiterima: xpRes.xpDiterima,
        naikLevel: xpRes.naikLevel,
        streakNote,
        xpNote
    };
}

const V2_COLOR_THEME = 0xfd4ddf;
const V2_COLOR_SUCCESS = 0x2ecc71;
const V2_COLOR_ERROR = 0xe74c3c;
const V2_COLOR_WARN = 0xf59e0b;

const SLOT_SYMBOL_META = Object.freeze({
    '🐺': { code: 'WOLF', accent: '#94a3b8', bg: 'rgba(148, 163, 184, 0.16)', mult: '1.5× / 5×' },
    '🐰': { code: 'HARE', accent: '#f472b6', bg: 'rgba(244, 114, 182, 0.16)', mult: '1.5× / 5×' },
    '🦊': { code: 'FOX', accent: '#fb923c', bg: 'rgba(251, 146, 60, 0.16)', mult: '1.5× / 5×' },
    '🐼': { code: 'PANDA', accent: '#34d399', bg: 'rgba(52, 211, 153, 0.16)', mult: '1.5× / 5×' },
    '🐉': { code: 'DRAGON', accent: '#facc15', bg: 'rgba(250, 204, 21, 0.18)', mult: '1.5× / 5×' }
});

function buatKanvasDasarMiniGame({
    width = 800,
    height = 420,
    accentHex = '#fd4ddf',
    title = 'LITTLE NOOK ARCADE',
    subtitle = '',
    badgeText = 'LIVE',
    badgeColor = '#fd4ddf'
}) {
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d');

    const bgGrad = ctx.createLinearGradient(0, 0, width, height);
    bgGrad.addColorStop(0, '#0c0916');
    bgGrad.addColorStop(0.55, '#17112a');
    bgGrad.addColorStop(1, '#100c1e');
    ctx.fillStyle = bgGrad;
    gambarKotakMelengkung(ctx, 0, 0, width, height, 26);
    ctx.fill();

    // Subtle arcade dot/grid lines
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.035)';
    ctx.lineWidth = 1;
    for (let x = 40; x < width; x += 48) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
        ctx.stroke();
    }
    for (let y = 40; y < height; y += 48) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
        ctx.stroke();
    }
    ctx.restore();

    const glowLeft = ctx.createRadialGradient(130, 80, 10, 130, 80, 280);
    glowLeft.addColorStop(0, 'rgba(253, 77, 223, 0.22)');
    glowLeft.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = glowLeft;
    ctx.fillRect(0, 0, width, height);

    const glowRight = ctx.createRadialGradient(width - 130, height - 70, 10, width - 130, height - 70, 280);
    glowRight.addColorStop(0, `${accentHex}33`);
    glowRight.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = glowRight;
    ctx.fillRect(0, 0, width, height);

    // Outer neon border
    ctx.strokeStyle = `${accentHex}aa`;
    ctx.lineWidth = 3;
    gambarKotakMelengkung(ctx, 2, 2, width - 4, height - 4, 26);
    ctx.stroke();

    // Inner glass container
    ctx.fillStyle = 'rgba(13, 12, 24, 0.72)';
    gambarKotakMelengkung(ctx, 20, 20, width - 40, height - 40, 20);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Header title + badge
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 26px sans-serif';
    ctx.fillText(title, 44, 64);

    if (subtitle) {
        ctx.fillStyle = '#a5a9c4';
        ctx.font = '600 15px sans-serif';
        ctx.fillText(subtitle, 44, 89);
    }

    ctx.font = 'bold 14px sans-serif';
    const badgeW = Math.max(118, ctx.measureText(badgeText).width + 36);
    const badgeX = width - 44 - badgeW;
    ctx.fillStyle = `${badgeColor}26`;
    gambarKotakMelengkung(ctx, badgeX, 42, badgeW, 34, 17);
    ctx.fill();
    ctx.strokeStyle = badgeColor;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = badgeColor;
    ctx.textAlign = 'center';
    ctx.fillText(badgeText, badgeX + badgeW / 2, 64);
    ctx.textAlign = 'left';

    return { canvas, ctx, width, height };
}

function gambarKartuMetrikMiniGame(ctx, x, y, w, h, label, value, accent = '#fd4ddf') {
    ctx.save();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.045)';
    gambarKotakMelengkung(ctx, x, y, w, h, 14);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.09)';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    ctx.fillStyle = accent;
    gambarKotakMelengkung(ctx, x, y + 10, 4, h - 20, 2);
    ctx.fill();

    ctx.fillStyle = '#9aa0bc';
    ctx.font = 'bold 12px sans-serif';
    ctx.fillText(label.toUpperCase(), x + 16, y + 24);

    ctx.fillStyle = '#f8fafc';
    ctx.font = 'bold 20px sans-serif';
    ctx.fillText(String(value).slice(0, 22), x + 16, y + 51);
    ctx.restore();
}

function gambarIkonSlotVektor(ctx, cx, cy, simbol, highlight = false, radius = 36, stretchY = 1) {
    const meta = SLOT_SYMBOL_META[simbol] || SLOT_SYMBOL_META['🐺'];
    const r = 36;
    const scale = radius / 36;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(scale, scale * stretchY);
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fillStyle = meta.bg;
    ctx.fill();
    ctx.lineWidth = highlight ? 3 : 2;
    ctx.strokeStyle = meta.accent;
    ctx.stroke();

    ctx.fillStyle = meta.accent;
    ctx.strokeStyle = meta.accent;
    ctx.lineWidth = 3;
    if (simbol === '🐺') {
        // Wolf angular crest
        ctx.beginPath();
        ctx.moveTo(-18, -18);
        ctx.lineTo(-8, -6);
        ctx.lineTo(8, -6);
        ctx.lineTo(18, -18);
        ctx.lineTo(16, 8);
        ctx.lineTo(0, 22);
        ctx.lineTo(-16, 8);
        ctx.closePath();
        ctx.stroke();
    } else if (simbol === '🐰') {
        // Hare twin ears + circle
        ctx.beginPath();
        ctx.ellipse(-8, -14, 5, 13, -0.15, 0, Math.PI * 2);
        ctx.ellipse(8, -14, 5, 13, 0.15, 0, Math.PI * 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(0, 8, 13, 0, Math.PI * 2);
        ctx.stroke();
    } else if (simbol === '🦊') {
        // Fox diamond mask
        ctx.beginPath();
        ctx.moveTo(-20, -14);
        ctx.lineTo(0, -2);
        ctx.lineTo(20, -14);
        ctx.lineTo(14, 10);
        ctx.lineTo(0, 22);
        ctx.lineTo(-14, 10);
        ctx.closePath();
        ctx.stroke();
    } else if (simbol === '🐼') {
        // Panda circle + twin round ears
        ctx.beginPath();
        ctx.arc(-14, -15, 7, 0, Math.PI * 2);
        ctx.arc(14, -15, 7, 0, Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.arc(0, 4, 16, 0, Math.PI * 2);
        ctx.stroke();
    } else {
        // Dragon radiant star-crown
        ctx.beginPath();
        ctx.moveTo(0, -22);
        ctx.lineTo(10, -5);
        ctx.lineTo(22, -10);
        ctx.lineTo(14, 12);
        ctx.lineTo(0, 22);
        ctx.lineTo(-14, 12);
        ctx.lineTo(-22, -10);
        ctx.lineTo(-10, -5);
        ctx.closePath();
        ctx.stroke();
    }
    ctx.restore();
    return meta;
}

function buatGambarCoinflipHD({ status, taruhan, payout = 0, streak = 0, xp = 0, spinStep = 0 }) {
    const isSpin = status === 'spinning';
    const isWin = status === 'win';
    const accentHex = isSpin ? '#fd4ddf' : isWin ? '#2ecc71' : '#e74c3c';
    const badgeText = isSpin ? 'SPINNING...' : isWin ? 'VICTORY' : 'DEFEAT';
    const { canvas, ctx, width } = buatKanvasDasarMiniGame({
        width: 800,
        height: 410,
        accentHex,
        title: 'COINFLIP 50 / 50',
        subtitle: 'Little Nook Neon Arcade',
        badgeText,
        badgeColor: accentHex
    });

    // Center glowing coin
    const cx = 210;
    const cy = 212;
    const scaleX = isSpin ? ([0.92, 0.38, 0.78, 0.28, 0.86][spinStep % 5]) : 1;

    ctx.save();
    const coinGlow = ctx.createRadialGradient(cx, cy, 12, cx, cy, 115);
    coinGlow.addColorStop(0, `${accentHex}55`);
    coinGlow.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = coinGlow;
    ctx.beginPath();
    ctx.arc(cx, cy, 115, 0, Math.PI * 2);
    ctx.fill();

    ctx.translate(cx, cy);
    ctx.scale(scaleX, 1);

    const rimGrad = ctx.createLinearGradient(-74, -74, 74, 74);
    if (isSpin) {
        rimGrad.addColorStop(0, '#fbbf24');
        rimGrad.addColorStop(0.5, '#fd4ddf');
        rimGrad.addColorStop(1, '#f59e0b');
    } else if (isWin) {
        rimGrad.addColorStop(0, '#fde047');
        rimGrad.addColorStop(0.5, '#f59e0b');
        rimGrad.addColorStop(1, '#2ecc71');
    } else {
        rimGrad.addColorStop(0, '#64748b');
        rimGrad.addColorStop(1, '#ef4444');
    }

    ctx.beginPath();
    ctx.arc(0, 0, 74, 0, Math.PI * 2);
    ctx.fillStyle = rimGrad;
    ctx.fill();

    ctx.beginPath();
    ctx.arc(0, 0, 60, 0, Math.PI * 2);
    ctx.fillStyle = '#151026';
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 34px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(isSpin ? '?' : isWin ? 'WIN' : 'X', 0, 2);
    ctx.restore();

    // Right outcome headline
    ctx.save();
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 30px sans-serif';
    ctx.fillText(
        isSpin ? 'Koin Sedang Berputar...' : isWin ? `Menang +${formatUang(payout)}!` : `Kalah ${formatUang(taruhan)}`,
        336,
        166
    );
    ctx.fillStyle = '#b4b8d0';
    ctx.font = '600 16px sans-serif';
    ctx.fillText(
        isSpin
            ? 'Menentukan hasil lemparan 50 / 50 secara acak'
            : isWin
                ? 'Koin berpihak padamu pada putaran ini!'
                : 'Belum beruntung, coba putar lagi!',
        336,
        196
    );
    ctx.restore();

    // Bottom metric cards
    const cardY = 298;
    const gap = 16;
    const cardW = (width - 88 - gap * 2) / 3;
    gambarKartuMetrikMiniGame(ctx, 44, cardY, cardW, 70, 'Taruhan', `${formatUang(taruhan)} koin`, '#fd4ddf');
    gambarKartuMetrikMiniGame(
        ctx,
        44 + cardW + gap,
        cardY,
        cardW,
        70,
        isSpin ? 'Peluang' : 'Hadiah',
        isSpin ? '50% (2.00×)' : `${formatUang(payout)} koin`,
        accentHex
    );
    gambarKartuMetrikMiniGame(
        ctx,
        44 + (cardW + gap) * 2,
        cardY,
        cardW,
        70,
        'Streak & EXP',
        isSpin ? 'Menunggu hasil' : `${streak >= 2 ? `${streak}× Streak • ` : ''}+${xp} EXP`,
        '#38bdf8'
    );

    return canvas.toBuffer('image/png');
}

function buatGambarSlotHD({ simbol, taruhan, status, payout = 0, streak = 0, xp = 0, lockedCount = 3, spinStep = 0 }) {
    const isSpin = status === 'spinning';
    const isJackpot = status === 'jackpot';
    const isWin = status === 'win' || isJackpot;
    const effectiveLocked = isSpin ? Math.max(0, Math.min(3, Number(lockedCount) || 0)) : 3;
    const nearJackpot = isSpin && effectiveLocked === 2 && simbol[0] && simbol[0] === simbol[1];
    const accentHex = isSpin
        ? (nearJackpot ? '#facc15' : '#fd4ddf')
        : isJackpot
            ? '#facc15'
            : isWin
                ? '#2ecc71'
                : '#e74c3c';
    const badgeText = isSpin
        ? (nearJackpot ? 'ALMOST 5×?!' : effectiveLocked === 0 ? 'SPINNING ALL' : `LOCKED ${effectiveLocked}/3`)
        : isJackpot
            ? 'JACKPOT 5×'
            : isWin
                ? 'WIN 1.5×'
                : 'ZONK';

    const { canvas, ctx, width } = buatKanvasDasarMiniGame({
        width: 800,
        height: 450,
        accentHex,
        title: 'L T N  •  ANIMAL SLOTS',
        subtitle: '3 Cocok = 5× Taruhan  •  2 Cocok = 1.5× Taruhan',
        badgeText,
        badgeColor: accentHex
    });

    const reelCount = 3;
    const reelW = 216;
    const reelH = 196;
    const reelGap = 30;
    const startX = (width - (reelW * reelCount + reelGap * (reelCount - 1))) / 2;
    const reelY = 112;
    const winY = reelY + 34;
    const winH = reelH - 42;
    const centerY = winY + winH / 2;

    const counts = {};
    for (const s of simbol) counts[s] = (counts[s] || 0) + 1;

    // Horizontal payline connectors across all 3 reels
    ctx.save();
    ctx.strokeStyle = isSpin
        ? (nearJackpot ? 'rgba(250, 204, 21, 0.55)' : 'rgba(253, 77, 223, 0.45)')
        : isWin
            ? `${accentHex}cc`
            : 'rgba(255, 255, 255, 0.14)';
    ctx.lineWidth = isWin || nearJackpot ? 3 : 2;
    ctx.setLineDash([6, 5]);
    ctx.beginPath();
    ctx.moveTo(startX - 18, centerY);
    ctx.lineTo(startX + reelW * reelCount + reelGap * (reelCount - 1) + 18, centerY);
    ctx.stroke();
    ctx.setLineDash([]);

    // Left & right payline triangle pointers
    const leftEdge = startX - 24;
    const rightEdge = startX + reelW * reelCount + reelGap * (reelCount - 1) + 24;
    ctx.fillStyle = accentHex;
    ctx.beginPath();
    ctx.moveTo(leftEdge, centerY - 9);
    ctx.lineTo(leftEdge + 12, centerY);
    ctx.lineTo(leftEdge, centerY + 9);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(rightEdge, centerY - 9);
    ctx.lineTo(rightEdge - 12, centerY);
    ctx.lineTo(rightEdge, centerY + 9);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    for (let i = 0; i < reelCount; i++) {
        const rx = startX + i * (reelW + reelGap);
        const sym = simbol[i] || '🐺';
        const reelSpinning = isSpin && i >= effectiveLocked;
        const matched = !isSpin && isWin && counts[sym] >= 2;
        const preMatch = nearJackpot && i < 2;
        const suspenseReel = nearJackpot && i === 2;
        const meta = SLOT_SYMBOL_META[sym] || SLOT_SYMBOL_META['🐺'];

        ctx.save();
        if (suspenseReel) {
            ctx.fillStyle = 'rgba(250, 204, 21, 0.11)';
        } else if (matched || preMatch) {
            ctx.fillStyle = 'rgba(46, 204, 113, 0.12)';
        } else if (reelSpinning) {
            ctx.fillStyle = 'rgba(56, 189, 248, 0.06)';
        } else {
            ctx.fillStyle = 'rgba(255, 255, 255, 0.04)';
        }
        gambarKotakMelengkung(ctx, rx, reelY, reelW, reelH, 18);
        ctx.fill();
        ctx.lineWidth = matched || preMatch || suspenseReel ? 3 : 1.5;
        ctx.strokeStyle = suspenseReel
            ? '#facc15'
            : matched
                ? accentHex
                : preMatch
                    ? '#facc15'
                    : reelSpinning
                        ? 'rgba(56, 189, 248, 0.55)'
                        : 'rgba(255, 255, 255, 0.16)';
        ctx.stroke();

        // Reel top bar
        ctx.fillStyle = reelSpinning
            ? (suspenseReel ? '#facc15' : '#38bdf8')
            : (matched || preMatch ? '#2ecc71' : '#8b91ad');
        ctx.font = 'bold 11px sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText(`REEL ${['L', 'T', 'N'][i]}`, rx + 14, reelY + 22);
        ctx.textAlign = 'right';
        ctx.fillText(
            reelSpinning
                ? (suspenseReel ? 'ALMOST!' : 'SPINNING')
                : isSpin
                    ? 'LOCKED'
                    : matched
                        ? 'MATCH'
                        : meta.code,
            rx + reelW - 14,
            reelY + 22
        );
        ctx.textAlign = 'center';

        // Clipped 3-row rolling drum window
        ctx.save();
        gambarKotakMelengkung(ctx, rx + 8, winY, reelW - 16, winH, 12);
        ctx.clip();

        // Drum background
        ctx.fillStyle = 'rgba(8, 7, 16, 0.85)';
        ctx.fillRect(rx + 8, winY, reelW - 16, winH);

        // Active center payline band
        ctx.fillStyle = matched || preMatch
            ? 'rgba(46, 204, 113, 0.14)'
            : suspenseReel
                ? 'rgba(250, 204, 21, 0.12)'
                : reelSpinning
                    ? 'rgba(253, 77, 223, 0.08)'
                    : 'rgba(255, 255, 255, 0.05)';
        ctx.fillRect(rx + 8, centerY - 34, reelW - 16, 68);

        ctx.strokeStyle = matched || preMatch
            ? 'rgba(46, 204, 113, 0.55)'
            : suspenseReel
                ? 'rgba(250, 204, 21, 0.6)'
                : 'rgba(255, 255, 255, 0.1)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(rx + 12, centerY - 34);
        ctx.lineTo(rx + reelW - 12, centerY - 34);
        ctx.moveTo(rx + 12, centerY + 34);
        ctx.lineTo(rx + reelW - 12, centerY + 34);
        ctx.stroke();

        const symIdx = Math.max(0, SLOT_SYMBOLS.indexOf(sym));
        const prevSym = SLOT_SYMBOLS[(symIdx + SLOT_SYMBOLS.length - 1) % SLOT_SYMBOLS.length];
        const nextSym = SLOT_SYMBOLS[(symIdx + 1) % SLOT_SYMBOLS.length];
        const prev2Sym = SLOT_SYMBOLS[(symIdx + SLOT_SYMBOLS.length - 2) % SLOT_SYMBOLS.length];

        if (reelSpinning) {
            // Fast motion-blur streaks
            ctx.strokeStyle = suspenseReel ? 'rgba(250, 204, 21, 0.22)' : 'rgba(56, 189, 248, 0.2)';
            ctx.lineWidth = 2;
            for (let l = 0; l < 5; l++) {
                const lx = rx + 26 + l * 40;
                const ly = winY + ((spinStep * 29 + i * 23 + l * 31) % (winH - 44));
                ctx.beginPath();
                ctx.moveTo(lx, ly);
                ctx.lineTo(lx, ly + 36);
                ctx.stroke();
            }

            const spinOffset = [22, -20, 16][(spinStep + i) % 3];
            const rowStep = 64;
            const ghostPositions = [
                { s: prev2Sym, y: centerY - rowStep * 2 + spinOffset, alpha: 0.2 },
                { s: prevSym, y: centerY - rowStep + spinOffset, alpha: 0.42 },
                { s: sym, y: centerY + spinOffset, alpha: 0.72 },
                { s: nextSym, y: centerY + rowStep + spinOffset, alpha: 0.35 }
            ];
            for (const g of ghostPositions) {
                ctx.save();
                ctx.globalAlpha = g.alpha;
                gambarIkonSlotVektor(ctx, rx + reelW / 2, g.y, g.s, false, 27, 1.12);
                ctx.restore();
            }
        } else {
            ctx.save();
            ctx.globalAlpha = 0.26;
            gambarIkonSlotVektor(ctx, rx + reelW / 2, centerY - 62, prevSym, false, 21, 1);
            gambarIkonSlotVektor(ctx, rx + reelW / 2, centerY + 62, nextSym, false, 21, 1);
            ctx.restore();

            gambarIkonSlotVektor(ctx, rx + reelW / 2, centerY, sym, matched || preMatch, 31, 1);
        }

        // Top & bottom cylindrical reel shadow vignette
        const topShade = ctx.createLinearGradient(0, winY, 0, winY + 38);
        topShade.addColorStop(0, 'rgba(7, 6, 14, 0.92)');
        topShade.addColorStop(1, 'rgba(7, 6, 14, 0)');
        ctx.fillStyle = topShade;
        ctx.fillRect(rx + 8, winY, reelW - 16, 38);

        const botShade = ctx.createLinearGradient(0, winY + winH - 38, 0, winY + winH);
        botShade.addColorStop(0, 'rgba(7, 6, 14, 0)');
        botShade.addColorStop(1, 'rgba(7, 6, 14, 0.92)');
        ctx.fillStyle = botShade;
        ctx.fillRect(rx + 8, winY + winH - 38, reelW - 16, 38);

        ctx.restore();
        ctx.restore();
    }

    const cardY = 334;
    const gap = 16;
    const cardW = (width - 88 - gap * 2) / 3;
    gambarKartuMetrikMiniGame(ctx, 44, cardY, cardW, 70, 'Taruhan', `${formatUang(taruhan)} koin`, '#fd4ddf');
    const spinStatusText = effectiveLocked === 0
        ? 'Memutar 3 reel...'
        : effectiveLocked === 1
            ? 'Reel 1 terkunci...'
            : nearJackpot
                ? '1 reel lagi JACKPOT!'
                : 'Reel 1 & 2 terkunci...';
    gambarKartuMetrikMiniGame(
        ctx,
        44 + cardW + gap,
        cardY,
        cardW,
        70,
        isSpin ? 'Status' : 'Payout',
        isSpin ? spinStatusText : `${formatUang(payout)} koin`,
        accentHex
    );
    gambarKartuMetrikMiniGame(
        ctx,
        44 + (cardW + gap) * 2,
        cardY,
        cardW,
        70,
        'Streak & EXP',
        isSpin ? 'Menunggu hasil' : `${streak >= 2 ? `${streak}× Streak • ` : ''}+${xp} EXP`,
        '#38bdf8'
    );

    return canvas.toBuffer('image/png');
}

function buatGambarGambleHD({ status, angkaPemain, angkaBot, taruhan, payout = 0, streak = 0, xp = 0 }) {
    const isRolling = status === 'rolling';
    const isWin = status === 'win';
    const isDraw = status === 'draw';
    const accentHex = isRolling ? '#fd4ddf' : isWin ? '#2ecc71' : isDraw ? '#f59e0b' : '#e74c3c';
    const badgeText = isRolling ? 'ROLLING DICE' : isWin ? 'VICTORY' : isDraw ? 'DRAW' : 'DEFEAT';

    const { canvas, ctx, width } = buatKanvasDasarMiniGame({
        width: 800,
        height: 430,
        accentHex,
        title: 'ADU ANGKA  •  HIGH ROLLER',
        subtitle: 'Skor tertinggi (0 – 100) memenangkan pot 2×',
        badgeText,
        badgeColor: accentHex
    });

    const boxW = 290;
    const boxH = 144;
    const boxY = 114;
    const leftX = 44;
    const rightX = width - 44 - boxW;

    const drawSide = (x, label, score, highlight) => {
        ctx.save();
        ctx.fillStyle = highlight ? `${accentHex}1f` : 'rgba(255, 255, 255, 0.04)';
        gambarKotakMelengkung(ctx, x, boxY, boxW, boxH, 18);
        ctx.fill();
        ctx.lineWidth = highlight ? 2.5 : 1.5;
        ctx.strokeStyle = highlight ? accentHex : 'rgba(255, 255, 255, 0.12)';
        ctx.stroke();

        ctx.fillStyle = '#a5a9c4';
        ctx.font = 'bold 14px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(label, x + boxW / 2, boxY + 32);

        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 62px sans-serif';
        ctx.fillText(String(score), x + boxW / 2, boxY + 105);
        ctx.restore();
    };

    drawSide(leftX, 'SKOR KAMU', angkaPemain, !isRolling && isWin);
    drawSide(rightX, 'SKOR LAWAN', angkaBot, !isRolling && !isWin && !isDraw);

    // Center VS badge
    ctx.save();
    ctx.beginPath();
    ctx.arc(width / 2, boxY + boxH / 2, 28, 0, Math.PI * 2);
    ctx.fillStyle = '#1b1530';
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = accentHex;
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 18px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('VS', width / 2, boxY + boxH / 2 + 1);
    ctx.restore();

    // Comparison duel bar
    const barX = 44;
    const barY = 276;
    const barW = width - 88;
    const barH = 14;
    const totalScore = Math.max(1, Number(angkaPemain) + Number(angkaBot));
    const playerRatio = Math.min(0.92, Math.max(0.08, Number(angkaPemain) / totalScore));
    ctx.save();
    ctx.fillStyle = '#ef444466';
    gambarKotakMelengkung(ctx, barX, barY, barW, barH, 7);
    ctx.fill();
    ctx.fillStyle = isRolling ? '#fd4ddf' : isDraw ? '#f59e0b' : '#2ecc71';
    gambarKotakMelengkung(ctx, barX, barY, Math.round(barW * playerRatio), barH, 7);
    ctx.fill();
    ctx.restore();

    const cardY = 314;
    const gap = 16;
    const cardW = (width - 88 - gap * 2) / 3;
    gambarKartuMetrikMiniGame(ctx, 44, cardY, cardW, 70, 'Taruhan', `${formatUang(taruhan)} koin`, '#fd4ddf');
    gambarKartuMetrikMiniGame(
        ctx,
        44 + cardW + gap,
        cardY,
        cardW,
        70,
        isRolling ? 'Status' : 'Hasil',
        isRolling ? 'Mengocok...' : isDraw ? 'Seri (Kembali)' : `${formatUang(payout)} koin`,
        accentHex
    );
    gambarKartuMetrikMiniGame(
        ctx,
        44 + (cardW + gap) * 2,
        cardY,
        cardW,
        70,
        'Streak & EXP',
        isRolling ? 'Menunggu hasil' : `${streak >= 2 ? `${streak}× Streak • ` : ''}+${xp} EXP`,
        '#38bdf8'
    );

    return canvas.toBuffer('image/png');
}

function buatGambarMinesHD({ taruhan, jumlahBom, jumlahBerlian, status, cashOutText, nextCashOutText, streak = 0, xp = 0 }) {
    const statusMap = {
        playing: { accent: '#fd4ddf', badge: 'PILIH KOTAK' },
        rolling: { accent: '#f59e0b', badge: 'MEMBUKA...' },
        cashout: { accent: '#2ecc71', badge: 'CASH OUT' },
        win: { accent: '#2ecc71', badge: 'JACKPOT!' },
        loss: { accent: '#e74c3c', badge: 'KENA BOM' },
        timeout: { accent: '#f59e0b', badge: 'TIMEOUT' }
    };
    const meta = statusMap[status] || statusMap.playing;
    const totalAman = Math.max(1, 9 - jumlahBom);

    const { canvas, ctx, width } = buatKanvasDasarMiniGame({
        width: 800,
        height: 410,
        accentHex: meta.accent,
        title: 'MINES  •  DIAMOND GRID',
        subtitle: `Buka berlian sebanyak mungkin tanpa menyentuh ${jumlahBom} bom`,
        badgeText: meta.badge,
        badgeColor: meta.accent
    });

    // Progress bar berlian
    const progX = 44;
    const progY = 114;
    const progW = width - 88;
    ctx.save();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.04)';
    gambarKotakMelengkung(ctx, progX, progY, progW, 64, 14);
    ctx.fill();
    ctx.fillStyle = '#b4b8d0';
    ctx.font = 'bold 13px sans-serif';
    ctx.fillText(`PROGRES BERLIAN AMAN: ${jumlahBerlian} / ${totalAman}`, progX + 18, progY + 25);
    if (xp > 0 || streak >= 2) {
        ctx.textAlign = 'right';
        ctx.fillStyle = '#38bdf8';
        ctx.fillText(`${streak >= 2 ? `${streak}× Streak • ` : ''}+${xp} EXP`, progX + progW - 18, progY + 25);
        ctx.textAlign = 'left';
    }
    const barW = progW - 36;
    ctx.fillStyle = 'rgba(255,255,255,0.08)';
    gambarKotakMelengkung(ctx, progX + 18, progY + 38, barW, 12, 6);
    ctx.fill();
    const fillW = Math.round(barW * Math.min(1, jumlahBerlian / totalAman));
    if (fillW > 0) {
        ctx.fillStyle = meta.accent;
        gambarKotakMelengkung(ctx, progX + 18, progY + 38, Math.max(12, fillW), 12, 6);
        ctx.fill();
    }
    ctx.restore();

    // 2x2 metric grid
    const gap = 16;
    const cardW = (width - 88 - gap) / 2;
    gambarKartuMetrikMiniGame(ctx, 44, 198, cardW, 74, 'Taruhan', `${formatUang(taruhan)} koin`, '#fd4ddf');
    gambarKartuMetrikMiniGame(ctx, 44 + cardW + gap, 198, cardW, 74, 'Jumlah Bom', `${jumlahBom} Bom / ${totalAman} Berlian`, '#f59e0b');
    gambarKartuMetrikMiniGame(ctx, 44, 288, cardW, 74, 'Cash Out Saat Ini', cashOutText, meta.accent);
    gambarKartuMetrikMiniGame(ctx, 44 + cardW + gap, 288, cardW, 74, 'Berlian Berikutnya', nextCashOutText, '#38bdf8');

    return canvas.toBuffer('image/png');
}

function buatPayloadMiniGameV2({
    accentColor = V2_COLOR_THEME,
    headerText,
    imageBuffer = null,
    imageName = 'minigame-card.png',
    footerText = null,
    actionRows = [],
    ephemeral = false
}) {
    const container = new ContainerBuilder()
        .setAccentColor(accentColor)
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(headerText));

    if (imageBuffer) {
        container.addMediaGalleryComponents(
            new MediaGalleryBuilder().addItems(
                new MediaGalleryItemBuilder().setURL(`attachment://${imageName}`)
            )
        );
    }
    if (footerText) {
        container
            .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
            .addTextDisplayComponents(new TextDisplayBuilder().setContent(footerText));
    }
    for (const row of actionRows) {
        container.addActionRowComponents(row);
    }

    return {
        components: [container],
        files: imageBuffer ? [new AttachmentBuilder(imageBuffer, { name: imageName })] : [],
        attachments: [],
        flags: ephemeral ? [MessageFlags.IsComponentsV2, MessageFlags.Ephemeral] : MessageFlags.IsComponentsV2
    };
}

function warnaStatusV2(status) {
    if (status === 'win' || status === 'jackpot' || status === 'cashout') return V2_COLOR_SUCCESS;
    if (status === 'loss') return V2_COLOR_ERROR;
    if (status === 'draw' || status === 'rolling' || status === 'timeout') return V2_COLOR_WARN;
    return V2_COLOR_THEME;
}

function acakSimbolSlot() {
    return Array.from({ length: 3 }, () => SLOT_SYMBOLS[Math.floor(Math.random() * SLOT_SYMBOLS.length)]);
}

function hitungHadiahSlot(simbol, taruhan) {
    const jumlahCocok = simbol.filter(item => item === simbol[0]).length;
    if (jumlahCocok === 3) return taruhan * 5;
    if (jumlahCocok === 2 || new Set(simbol).size === 2) return Math.floor(taruhan * 1.5);
    return 0;
}

function buatPayloadSlotV2({ userId, simbol, taruhan, status, payout = 0, streak = 0, xp = 0, bonusStreakKoin = 0, saldoText = null, actionRows = [], ephemeral = false, lockedCount = 3, spinStep = 0 }) {
    const imageBuffer = buatGambarSlotHD({ simbol, taruhan, status, payout, streak, xp, lockedCount, spinStep });
    const isSpin = status === 'spinning';
    const effectiveLocked = isSpin ? Math.max(0, Math.min(3, Number(lockedCount) || 0)) : 3;
    const nearJackpot = isSpin && effectiveLocked === 2 && simbol[0] && simbol[0] === simbol[1];
    const reelPreview = simbol.map((s, idx) => (idx < effectiveLocked ? s : '🌀')).join('  |  ');
    const headerText = isSpin
        ? `🎰 **<@${userId}> memutar L T N Slots** • Taruhan **${formatUang(taruhan)} koin**\n` +
          `[  ${reelPreview}  ]  •  ${nearJackpot ? '🔥 *Hampir Jackpot! Menunggu reel terakhir...*' : effectiveLocked === 0 ? '*Semua reel berputar...*' : `*Reel ${effectiveLocked}/3 terkunci...*`}`
        : status === 'jackpot'
            ? `🎉 **JACKPOT!** [ ${simbol.join(' | ')} ] • <@${userId}> menang **${formatUang(payout)} koin**!`
            : status === 'win'
                ? `✨ [ ${simbol.join(' | ')} ] • <@${userId}> menang **${formatUang(payout)} koin**!`
                : `💀 **Zonk!** [ ${simbol.join(' | ')} ] • Taruhan **${formatUang(taruhan)} koin** milik <@${userId}> hangus.`;

    const footerParts = [];
    if (!isSpin) {
        if (xp > 0) footerParts.push(`⭐ **+${xp} EXP**`);
        if (streak >= 2) footerParts.push(`🔥 Win Streak **${streak}×**${bonusStreakKoin > 0 ? ` (+${formatUang(bonusStreakKoin)})` : ''}`);
        if (saldoText) footerParts.push(`💰 Saldo: **${saldoText}**`);
    }
    return buatPayloadMiniGameV2({
        accentColor: nearJackpot ? V2_COLOR_WARN : warnaStatusV2(status),
        headerText,
        imageBuffer,
        imageName: 'slot-card.png',
        footerText: footerParts.length ? footerParts.join('  •  ') : null,
        actionRows,
        ephemeral
    });
}

async function jalankanSpinSlotV2({ userId, taruhan, ephemeral = false, kirimAwal, editFrame }) {
    const hasil = acakSimbolSlot();
    const frame0 = acakSimbolSlot();
    await kirimAwal(buatPayloadSlotV2({ userId, simbol: frame0, taruhan, status: 'spinning', lockedCount: 0, spinStep: 0, ephemeral }));

    await jeda(520);
    const frame1 = [hasil[0], acakSimbolSlot()[0], acakSimbolSlot()[1]];
    await editFrame(buatPayloadSlotV2({ userId, simbol: frame1, taruhan, status: 'spinning', lockedCount: 1, spinStep: 1, ephemeral }));

    await jeda(520);
    const frame2 = [hasil[0], hasil[1], acakSimbolSlot()[2]];
    await editFrame(buatPayloadSlotV2({ userId, simbol: frame2, taruhan, status: 'spinning', lockedCount: 2, spinStep: 2, ephemeral }));

    await jeda(hasil[0] === hasil[1] ? 680 : 520);
    return hasil;
}

function buatPayloadCoinflipV2({ userId, taruhan, status, payout = 0, streak = 0, xp = 0, bonusStreakKoin = 0, spinStep = 0, saldoText = null, actionRows = [], ephemeral = false }) {
    const imageBuffer = buatGambarCoinflipHD({ status, taruhan, payout, streak, xp, spinStep });
    const isSpin = status === 'spinning';
    const headerText = isSpin
        ? `🪙 **<@${userId}> melempar koin** • Taruhan **${formatUang(taruhan)} koin**`
        : status === 'win'
            ? `🎉 **<@${userId}> menang Coinflip!** Hadiah **${formatUang(payout)} koin**`
            : `💀 **<@${userId}> kalah Coinflip!** Kehilangan **${formatUang(taruhan)} koin**`;

    const footerParts = [];
    if (!isSpin) {
        if (xp > 0) footerParts.push(`⭐ **+${xp} EXP**`);
        if (streak >= 2) footerParts.push(`🔥 Win Streak **${streak}×**${bonusStreakKoin > 0 ? ` (+${formatUang(bonusStreakKoin)})` : ''}`);
        if (saldoText) footerParts.push(`💰 Saldo: **${saldoText}**`);
    }
    return buatPayloadMiniGameV2({
        accentColor: warnaStatusV2(status),
        headerText,
        imageBuffer,
        imageName: 'coinflip-card.png',
        footerText: footerParts.length ? footerParts.join('  •  ') : null,
        actionRows,
        ephemeral
    });
}

function buatPayloadGambleV2({ userId, taruhan, angkaPemain, angkaBot, status, payout = 0, streak = 0, xp = 0, bonusStreakKoin = 0, saldoText = null, actionRows = [], ephemeral = false }) {
    const imageBuffer = buatGambarGambleHD({ status, angkaPemain, angkaBot, taruhan, payout, streak, xp });
    const isRoll = status === 'rolling';
    const headerText = isRoll
        ? `🎲 **<@${userId}> mengocok dadu Adu Angka** • Taruhan **${formatUang(taruhan)} koin**`
        : status === 'draw'
            ? `🤝 **Seri!** Skor **${angkaPemain} vs ${angkaBot}** — taruhan <@${userId}> dikembalikan.`
            : status === 'win'
                ? `🎉 **<@${userId}> menang Adu Angka (${angkaPemain} vs ${angkaBot})!** Hadiah **${formatUang(payout)} koin**`
                : `💀 **<@${userId}> kalah Adu Angka (${angkaPemain} vs ${angkaBot}).**`;

    const footerParts = [];
    if (!isRoll) {
        if (xp > 0) footerParts.push(`⭐ **+${xp} EXP**`);
        if (streak >= 2) footerParts.push(`🔥 Win Streak **${streak}×**${bonusStreakKoin > 0 ? ` (+${formatUang(bonusStreakKoin)})` : ''}`);
        if (saldoText) footerParts.push(`💰 Saldo: **${saldoText}**`);
    }
    return buatPayloadMiniGameV2({
        accentColor: warnaStatusV2(status),
        headerText,
        imageBuffer,
        imageName: 'gamble-card.png',
        footerText: footerParts.length ? footerParts.join('  •  ') : null,
        actionRows,
        ephemeral
    });
}


function buatTampilanMines({ userId = null, taruhan, jumlahBom, jumlahBerlian, status, aman, bom, pilihan, streak = 0, xp = 0, saldoText = null, actionRows = [], ephemeral = false }) {
    const pengali = pengaliMines(jumlahBom, jumlahBerlian);
    const cashOut = Math.floor(taruhan * pengali);
    const formatPengali = (nilai, multiplier) => `${formatUang(nilai)} (${multiplier.toFixed(2)}×)`;
    const nextPengali = jumlahBerlian < 9 - jumlahBom ? pengaliMines(jumlahBom, jumlahBerlian + 1) : null;
    const nextCashOut = nextPengali === null
        ? 'Maksimal'
        : formatPengali(Math.floor(taruhan * nextPengali), nextPengali);
    const kalah = status === 'loss';
    const cashOutText = kalah ? '0 (0.00×)' : formatPengali(cashOut, pengali);
    const imageBuffer = buatGambarMinesHD({
        taruhan,
        jumlahBom,
        jumlahBerlian,
        status,
        cashOutText,
        nextCashOutText: kalah ? '—' : nextCashOut,
        streak,
        xp
    });

    const userMention = userId ? `<@${userId}> ` : '';
    const headerMap = {
        playing: `💎 **Mines** — ${userMention}pilih kotak aman dan hindari **${jumlahBom} bom**.`,
        rolling: `🔄 **Mines** — ${userMention}sedang membuka kotak...`,
        cashout: `💵 **Cash Out!** ${userMention}mengamankan **${formatUang(cashOut)} koin**.`,
        win: `💎 **JACKPOT MINES!** ${userMention}menyapu seluruh berlian dan menang **${formatUang(cashOut)} koin**!`,
        loss: `💥 **BOOM!** ${userMention}menginjak ranjau dan kehilangan **${formatUang(taruhan)} koin**.`,
        timeout: `⏱️ **Mines Timeout** — ${userMention}otomatis Cash Out **${formatUang(cashOut)} koin**.`
    };
    const footerParts = [];
    if (xp > 0) footerParts.push(`⭐ **+${xp} EXP**`);
    if (streak >= 2) footerParts.push(`🔥 Win Streak **${streak}×**`);
    if (saldoText) footerParts.push(`💰 Saldo: **${saldoText}**`);

    return buatPayloadMiniGameV2({
        accentColor: warnaStatusV2(status),
        headerText: headerMap[status] || headerMap.playing,
        imageBuffer,
        imageName: 'mines-card.png',
        footerText: footerParts.length ? footerParts.join('  •  ') : null,
        actionRows,
        ephemeral
    });
}

function buatKomponenMines({ taruhan, jumlahBom, aman, bom, pilihan, selesai, processing }) {
    const rows = [];
    for (let awal = 0; awal < 9; awal += 3) {
        rows.push(new ActionRowBuilder().addComponents(
            ...Array.from({ length: 3 }, (_, offset) => {
                const nomor = awal + offset;
                const status = pilihan.get(nomor);
                const terungkap = selesai;
                const kenaBom = status === 'mine';
                const amanTerpilih = aman.has(nomor);
                const emoji = status === 'rolling'
                    ? '🔄'
                    : kenaBom
                        ? '💥'
                        : (terungkap && bom.has(nomor))
                            ? '💣'
                            : (amanTerpilih || (terungkap && !bom.has(nomor)))
                                ? '💎'
                                : '🔹';
                const button = new ButtonBuilder()
                    .setCustomId(`mines-cell-${nomor}`)
                    .setEmoji(emoji)
                    .setStyle(ButtonStyle.Secondary)
                    .setDisabled(selesai || processing || status === 'rolling' || amanTerpilih);
                return button;
            })
        ));
    }
    if (!selesai) {
        rows.push(new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setCustomId('mines-cashout')
                .setLabel('Cash Out')
                .setEmoji('💵')
                .setStyle(ButtonStyle.Success)
                .setDisabled(processing)
        ));
    }
    return rows;
}

function buatZooEmbed(member, pemain) {
    const koleksi = Object.entries(pemain.zoo).filter(([, jumlah]) => Number.isSafeInteger(jumlah) && jumlah > 0);
    const totalHewan = koleksi.reduce((sum, [, jumlah]) => sum + jumlah, 0);
    const nilaiZoo = koleksi.reduce((sum, [nama, jumlah]) => {
        const hewan = HEWAN.find(item => item.nama === nama);
        return sum + (hewan ? hewan.nilai * jumlah : 0);
    }, 0);
    const deskripsi = koleksi.length
        ? koleksi.map(([nama, jumlah]) => {
            const hewan = HEWAN.find(item => item.nama === nama);
            return `• **${nama}** ×${formatUang(jumlah)}${hewan ? ` — ${hewan.kelangkaan} • ${formatUang(hewan.nilai)} koin/ekor` : ''}`;
        }).join('\n')
        : 'Zoo kamu masih kosong.\n\nGunakan **Berburu** untuk mulai mengumpulkan hewan.';
    return new EmbedBuilder()
        .setColor(THEME_COLOR)
        .setAuthor({ name: `KOLEKSI PEMAIN  •  ${member.displayName}` })
        .setTitle('🦒 Zoo')
        .addFields(
            { name: 'Jumlah hewan', value: `**${formatUang(totalHewan)}**`, inline: true },
            { name: 'Estimasi nilai jual', value: `**${formatUang(nilaiZoo)} koin**`, inline: true }
        )
        .setDescription(deskripsi)
        .setThumbnail(member.user.displayAvatarURL({ size: 256 }))
        .setFooter({ text: 'Hewan dapat dijual seluruhnya melalui Aksi lainnya → Jual semua hewan' })
        .setTimestamp();
}

function pengaliMines(jumlahBom, jumlahBerlian) {
    if (jumlahBerlian === 0) return 1;
    let peluangBertahan = 1;
    for (let pilihan = 0; pilihan < jumlahBerlian; pilihan++) {
        peluangBertahan *= (9 - jumlahBom - pilihan) / (9 - pilihan);
    }
    return 0.95 / peluangBertahan;
}

function buatMenuGame(userId) {
    return new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
            .setCustomId(`dashboard-game:${userId}`)
            .setPlaceholder('Pilih permainan')
            .addOptions(
                { label: 'Coinflip', value: 'cf', description: 'Lempar koin otomatis dengan taruhan', emoji: '🪙' },
                { label: 'Slot', value: 'slot', description: 'Cocokkan simbol hewan, LTN, dan uang', emoji: '🎰' },
                { label: 'Adu Angka', value: 'gamble', description: 'Adu angka dadu 0–100', emoji: '🎲' },
                { label: 'Mines', value: 'mines', description: 'Cari berlian dan amankan cash out', emoji: '💎' },
                { label: 'Work (Shift)', value: 'work', description: 'Kerja shift interaktif berhadiah koin & EXP', emoji: '💼' }
            )
    );
}

function buatModalTaruhan(userId, guildId, game) {
    const judul = { cf: 'Coinflip', slot: 'Slot', gamble: 'Adu Angka', mines: 'Mines' }[game];
    if (!judul) return null;
    const modal = new ModalBuilder()
        .setCustomId(`dashboard-game-modal:${guildId}:${userId}:${game}`)
        .setTitle(`Mulai ${judul}`);
    const taruhan = new TextInputBuilder()
        .setCustomId('bet')
        .setLabel('Taruhan (angka, titik ribuan, atau all)')
        .setPlaceholder('1.000')
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setMaxLength(20);
    modal.addComponents(new ActionRowBuilder().addComponents(taruhan));
    if (game === 'mines') {
        modal.addComponents(new ActionRowBuilder().addComponents(
            new TextInputBuilder().setCustomId('bombs').setLabel('Jumlah bom (1 sampai 8)').setPlaceholder('3').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(1)
        ));
    }
    return modal;
}

async function jalankanGameUI(interaction, { game, userId, taruhan, jumlahBom = 3 }) {
    const guild = interaction.guild;
    if (!guild || interaction.user.id !== userId) {
        await interaction.reply({ content: 'Permainan ini hanya dapat dijalankan oleh pemilik dashboard.', ephemeral: true });
        return;
    }
    const server = ambilDataServer(guild.id);
    const pemain = ambilDataPemain(server, userId, guild.id);
    const uangData = economyData.servers[guild.id];
    if (!Number.isSafeInteger(taruhan) || taruhan < 1 || !cukupSaldo(uangData, userId, taruhan)) {
        await interaction.reply({ content: 'Taruhan tidak valid atau saldo koin kamu tidak cukup.', ephemeral: true });
        return;
    }
    if (game === 'mines' && (!Number.isInteger(jumlahBom) || jumlahBom < 1 || jumlahBom > 8)) {
        await interaction.reply({ content: 'Jumlah bom harus 1 sampai 8.', ephemeral: true });
        return;
    }
    if (!['cf', 'slot', 'gamble', 'mines'].includes(game)) {
        await interaction.reply({ content: 'Jenis permainan tidak dikenal.', ephemeral: true });
        return;
    }
    if ((game === 'slot' && (!Number.isSafeInteger(taruhan * 5) || (!saldoTidakTerbatas(userId) && !Number.isSafeInteger(uangData[userId] - taruhan + taruhan * 5)))) ||
        (game === 'mines' && !Number.isSafeInteger(taruhan * MINES_MAX_PAYOUT_MULTIPLIER)) ||
        (game !== 'slot' && game !== 'mines' && !saldoTidakTerbatas(userId) && !Number.isSafeInteger(uangData[userId] + taruhan))) {
        await interaction.reply({ content: 'Taruhan terlalu besar untuk diproses dengan aman.', ephemeral: true });
        return;
    }
    const sisaCooldown = mulaiCooldownGame(pemain, game, COOLDOWN_MINI_GAME);
    if (sisaCooldown > 0) {
        await interaction.reply({ content: teksCooldownMiniGame(userId, sisaCooldown), ephemeral: true });
        return;
    }

    kurangiSaldo(uangData, userId, taruhan);
    if (game === 'mines') {
        pemain.stats.games = (pemain.stats.games || 0) + 1;
        catatProgresQuest(pemain, 'activity', 1);
        simpanRiwayat(pemain, 'mines mulai', -taruhan, `${jumlahBom} bom`);
    }
    simpanUang();
    simpanOwoState();
    let settled = false;
    const isModalOrigin = !interaction.isButton();
    const isFromV2 = Boolean(interaction.message?.flags?.has(MessageFlags.IsComponentsV2));
    const replyEphemeral = isModalOrigin || Boolean(interaction.message?.flags?.has(MessageFlags.Ephemeral));
    try {
        if (interaction.isButton() && isFromV2) {
            await interaction.deferUpdate();
        } else {
            await interaction.deferReply(replyEphemeral ? { flags: MessageFlags.Ephemeral } : {});
        }
        const editEphemeral = !isFromV2 && replyEphemeral;

        if (game === 'mines') {
            const aman = new Set();
            const pilihanKotak = new Map();
            const bom = new Set();
            while (bom.size < jumlahBom) bom.add(Math.floor(Math.random() * 9));
            let selesai = false;
            let processing = false;
            const hitungCashOut = () => Math.floor(taruhan * pengaliMines(jumlahBom, aman.size));
            const buatGrid = () => buatKomponenMines({
                taruhan, jumlahBom, aman, bom, pilihan: pilihanKotak, selesai, processing
            });
            const buatKartu = (status, extra = {}) => buatTampilanMines({
                userId,
                taruhan,
                jumlahBom,
                jumlahBerlian: aman.size,
                status,
                aman,
                bom,
                pilihan: pilihanKotak,
                streak: extra.streak || 0,
                xp: extra.xp || 0,
                saldoText: extra.saldoText || null,
                actionRows: extra.actionRows || buatGrid(),
                ephemeral: extra.ephemeral ?? editEphemeral
            });
            const gameMessage = await interaction.editReply(buatKartu('playing'));
            const collector = gameMessage.createMessageComponentCollector({
                time: 120000,
                filter: component => component.customId.startsWith('mines-')
            });
            collector.on('collect', async component => {
                try {
                    if (component.user.id !== userId) {
                        await component.reply({ content: 'Permainan ini bukan milikmu.', ephemeral: true });
                        return;
                    }
                    if (selesai || processing) {
                        await component.reply({ content: selesai ? 'Permainan ini sudah selesai.' : 'Tunggu sampai pilihan sebelumnya selesai.', ephemeral: true });
                        return;
                    }
                    if (component.customId === 'mines-cashout') {
                        const hadiah = hitungCashOut();
                        const menang = aman.size > 0;
                        if (menang) {
                            pemain.gameWinStreak = (pemain.gameWinStreak || 0) + 1;
                            pemain.bestGameStreak = Math.max(pemain.bestGameStreak || 0, pemain.gameWinStreak);
                        }
                        tambahSaldo(uangData, userId, hadiah);
                        simpanRiwayat(pemain, 'mines cash out', hadiah - taruhan, `${aman.size} berlian, ${jumlahBom} bom`);
                        simpanUang();
                        simpanOwoState();
                        const memberMines = component.member || interaction.member || await guild.members.fetch(userId).catch(() => null);
                        const xpRes = await tambahXpPemain(memberMines, pemain, menang ? 10 + Math.min(10, aman.size * 2) : 0, interaction.channel);
                        settled = true;
                        selesai = true;
                        collector.stop('selesai');
                        await component.update(buatKartu('cashout', {
                            streak: pemain.gameWinStreak,
                            xp: xpRes.xpDiterima,
                            saldoText: tampilkanSaldo(userId, uangData[userId]),
                            actionRows: [...buatGrid(), ...tombolMainLagi(userId, 'mines', taruhan, String(jumlahBom))],
                            ephemeral: false
                        }));
                        return;
                    }
                    const nomor = Number(component.customId.slice('mines-cell-'.length));
                    if (!Number.isInteger(nomor) || nomor < 0 || nomor > 8 || aman.has(nomor)) {
                        await component.reply({ content: 'Kotak tidak valid atau sudah dipilih.', ephemeral: true });
                        return;
                    }
                    processing = true;
                    collector.resetTimer();
                    pilihanKotak.set(nomor, 'rolling');
                    await component.update(buatKartu('rolling', { ephemeral: false }));
                    await jeda(650);
                    if (bom.has(nomor)) {
                        pilihanKotak.set(nomor, 'mine');
                        pemain.gameWinStreak = 0;
                        selesai = true;
                        simpanRiwayat(pemain, 'mines kalah', -taruhan, `${aman.size} berlian, ${jumlahBom} bom`);
                        simpanUang();
                        simpanOwoState();
                        settled = true;
                        collector.stop('selesai');
                        await component.editReply(buatKartu('loss', {
                            saldoText: tampilkanSaldo(userId, uangData[userId]),
                            actionRows: [...buatGrid(), ...tombolMainLagi(userId, 'mines', taruhan, String(jumlahBom))],
                            ephemeral: false
                        }));
                        return;
                    }
                    aman.add(nomor);
                    pilihanKotak.set(nomor, 'diamond');
                    if (aman.size === 9 - jumlahBom) {
                        const hadiah = hitungCashOut();
                        pemain.gameWinStreak = (pemain.gameWinStreak || 0) + 1;
                        pemain.bestGameStreak = Math.max(pemain.bestGameStreak || 0, pemain.gameWinStreak);
                        tambahSaldo(uangData, userId, hadiah);
                        simpanRiwayat(pemain, 'mines jackpot', hadiah - taruhan, `${aman.size} berlian, ${jumlahBom} bom`);
                        simpanUang();
                        simpanOwoState();
                        const memberMines = component.member || interaction.member || await guild.members.fetch(userId).catch(() => null);
                        const xpRes = await tambahXpPemain(memberMines, pemain, 20, interaction.channel);
                        settled = true;
                        selesai = true;
                        collector.stop('selesai');
                        await component.editReply(buatKartu('win', {
                            streak: pemain.gameWinStreak,
                            xp: xpRes.xpDiterima,
                            saldoText: tampilkanSaldo(userId, uangData[userId]),
                            actionRows: [...buatGrid(), ...tombolMainLagi(userId, 'mines', taruhan, String(jumlahBom))],
                            ephemeral: false
                        }));
                        return;
                    }
                    processing = false;
                    await component.editReply(buatKartu('playing', { ephemeral: false }));
                } catch (error) {
                    console.error('Gagal memproses interaksi Mines dashboard:', error);
                    processing = false;
                    if (!component.replied && !component.deferred) {
                        await component.reply({ content: 'Aksi Mines gagal diproses. Coba kembali.', ephemeral: true }).catch(replyError => console.error('Gagal membalas interaksi Mines:', replyError));
                    }
                }
            });
            collector.on('end', async (_, reason) => {
                if (reason !== 'time' || selesai) return;
                const hadiah = hitungCashOut();
                tambahSaldo(uangData, userId, hadiah);
                simpanRiwayat(pemain, 'mines cash out otomatis', hadiah - taruhan, `${aman.size} berlian, ${jumlahBom} bom`);
                simpanUang();
                simpanOwoState();
                settled = true;
                selesai = true;
                try {
                    await gameMessage.edit(buatKartu('timeout', {
                        saldoText: tampilkanSaldo(userId, uangData[userId]),
                        actionRows: [...buatGrid(), ...tombolMainLagi(userId, 'mines', taruhan, String(jumlahBom))],
                        ephemeral: false
                    }));
                } catch (error) {
                    console.error('Gagal menyelesaikan Mines setelah timeout:', error);
                }
            });
            return;
        }

        let payloadAkhir = null;
        const memberGame = interaction.member || await guild.members.fetch(userId).catch(() => null);
        if (game === 'cf') {
            await interaction.editReply(buatPayloadCoinflipV2({ userId, taruhan, status: 'spinning', spinStep: 0, ephemeral: editEphemeral }));
            for (const step of [1, 2]) {
                await jeda(420);
                await interaction.editReply(buatPayloadCoinflipV2({ userId, taruhan, status: 'spinning', spinStep: step, ephemeral: editEphemeral }));
            }
            const menang = Math.random() < 0.5;
            const hadiahDasar = menang ? taruhan * 2 : 0;
            const infoHasil = await selesaikanHasilMiniGame({
                member: memberGame,
                pemain,
                uangData,
                userId,
                game: 'cf',
                taruhan,
                menang,
                payoutDasar: hadiahDasar,
                detail: menang ? 'menang' : 'kalah',
                notifyChannel: interaction.channel
            });
            payloadAkhir = buatPayloadCoinflipV2({
                userId,
                taruhan,
                status: menang ? 'win' : 'loss',
                payout: infoHasil.payoutTotal,
                streak: infoHasil.streak,
                xp: infoHasil.xpDiterima,
                bonusStreakKoin: infoHasil.bonusStreakKoin,
                saldoText: tampilkanSaldo(userId, uangData[userId]),
                actionRows: tombolMainLagi(userId, 'cf', taruhan),
                ephemeral: editEphemeral
            });
        } else if (game === 'slot') {
            const hasil = await jalankanSpinSlotV2({
                userId,
                taruhan,
                ephemeral: editEphemeral,
                kirimAwal: payload => interaction.editReply(payload),
                editFrame: payload => interaction.editReply(payload)
            });
            const hadiahDasar = hitungHadiahSlot(hasil, taruhan);
            const infoHasil = await selesaikanHasilMiniGame({
                member: memberGame,
                pemain,
                uangData,
                userId,
                game: 'slot',
                taruhan,
                menang: hadiahDasar > 0,
                payoutDasar: hadiahDasar,
                detail: hasil.join(' '),
                notifyChannel: interaction.channel
            });
            const statusSlot = hadiahDasar >= taruhan * 5 ? 'jackpot' : hadiahDasar > 0 ? 'win' : 'loss';
            payloadAkhir = buatPayloadSlotV2({
                userId,
                simbol: hasil,
                taruhan,
                status: statusSlot,
                payout: infoHasil.payoutTotal,
                streak: infoHasil.streak,
                xp: infoHasil.xpDiterima,
                bonusStreakKoin: infoHasil.bonusStreakKoin,
                saldoText: tampilkanSaldo(userId, uangData[userId]),
                actionRows: tombolMainLagi(userId, 'slot', taruhan),
                ephemeral: editEphemeral
            });
        } else {
            let angkaPemain = Math.floor(Math.random() * 101);
            let angkaBot = Math.floor(Math.random() * 101);
            await interaction.editReply(buatPayloadGambleV2({ userId, taruhan, angkaPemain, angkaBot, status: 'rolling', ephemeral: editEphemeral }));
            for (let putaran = 0; putaran < 2; putaran++) {
                await jeda(420);
                angkaPemain = Math.floor(Math.random() * 101);
                angkaBot = Math.floor(Math.random() * 101);
                await interaction.editReply(buatPayloadGambleV2({ userId, taruhan, angkaPemain, angkaBot, status: 'rolling', ephemeral: editEphemeral }));
            }
            const menang = angkaPemain > angkaBot;
            const seri = angkaPemain === angkaBot;
            const infoHasil = await selesaikanHasilMiniGame({
                member: memberGame,
                pemain,
                uangData,
                userId,
                game: 'gamble',
                taruhan,
                menang,
                seri,
                payoutDasar: menang ? taruhan * 2 : 0,
                detail: `${angkaPemain} vs ${angkaBot}`,
                notifyChannel: interaction.channel
            });
            payloadAkhir = buatPayloadGambleV2({
                userId,
                taruhan,
                angkaPemain,
                angkaBot,
                status: seri ? 'draw' : menang ? 'win' : 'loss',
                payout: infoHasil.payoutTotal,
                streak: infoHasil.streak,
                xp: infoHasil.xpDiterima,
                bonusStreakKoin: infoHasil.bonusStreakKoin,
                saldoText: tampilkanSaldo(userId, uangData[userId]),
                actionRows: tombolMainLagi(userId, 'gamble', taruhan),
                ephemeral: editEphemeral
            });
        }
        settled = true;
        await interaction.editReply(payloadAkhir);
    } catch (error) {
        if (!settled) {
            tambahSaldo(uangData, userId, taruhan);
            pemain.gameCooldowns[game] = 0;
            simpanUang();
            simpanOwoState();
        }
        console.error(`Gagal menjalankan game UI ${game}:`, error);
        if (interaction.deferred || interaction.replied) {
            await interaction.editReply(buatPayloadMiniGameV2({
                accentColor: V2_COLOR_ERROR,
                headerText: settled ? '⚠️ Hasil sudah disimpan, tetapi tampilan gagal diperbarui.' : '⚠️ Permainan gagal diproses; taruhan telah dikembalikan.',
                ephemeral: !isFromV2 && replyEphemeral
            })).catch(replyError => console.error('Gagal memberi status game UI:', replyError));
        } else {
            await interaction.reply({ content: 'Permainan gagal diproses.', ephemeral: true }).catch(replyError => console.error('Gagal membalas game UI:', replyError));
        }
    }
}

if (!fs.existsSync(PATH_FILTER)) fs.writeFileSync(PATH_FILTER, JSON.stringify({ globalWords: [] }));
let filterData = JSON.parse(fs.readFileSync(PATH_FILTER, 'utf8'));
if (Array.isArray(filterData)) {
    if (filterData.some(kata => typeof kata !== 'string')) throw new Error('Isi bad_words.json harus berupa array teks.');
    filterData = { globalWords: filterData };
    fs.writeFileSync(PATH_FILTER, JSON.stringify(filterData, null, 2));
}
if (!filterData || typeof filterData !== 'object' || Array.isArray(filterData)) {
    throw new Error('Isi bad_words.json harus berupa array kata lama atau objek globalWords.');
}
if (!Array.isArray(filterData.globalWords) || filterData.globalWords.some(kata => typeof kata !== 'string')) {
    throw new Error('Properti globalWords di bad_words.json harus berupa array teks.');
}

function normalisasiTeks(teks) {
    return teks
        .normalize('NFKC')
        .toLocaleLowerCase('id-ID')
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();
}

function pesanMengandungPemicu(pesan, pemicu) {
    const pesanNormal = normalisasiTeks(pesan);
    const pemicuNormal = normalisasiTeks(pemicu);
    return Boolean(pemicuNormal) && ` ${pesanNormal} `.includes(` ${pemicuNormal} `);
}

function ambilPengaturanAutoRespons(server) {
    if (!Array.isArray(server.settings.autoResponses)) server.settings.autoResponses = [];
    server.settings.autoResponsesEnabled = server.settings.autoResponsesEnabled !== false;
    return server.settings.autoResponses;
}

function amanUntukTeksDiscord(teks) {
    return teks.replace(/`/g, 'ˋ').replace(/@/g, '@\u200b');
}

function simpanKataFilter() {
    simpanOwoState();
}

function xpUntukLevel(level) {
    return 100 + level * 50;
}

async function daftarkanSlashCommandServer(guild) {
    try {
        await guild.commands.set(SLASH_COMMANDS);
        console.log(`✅ Slash command disinkronkan di server ${guild.id}.`);
        return true;
    } catch (error) {
        console.error(`Gagal mendaftarkan slash command di server ${guild.id}:`, error);
        return false;
    }
}

async function berikanRoleLevelJikaAda(member, targetLevel) {
    if (!member?.guild || !Number.isInteger(targetLevel) || targetLevel <= 0) return [];
    const server = ambilDataServer(member.guild.id);
    const levelRoles = server.settings.levelRoles || {};
    const botMember = member.guild.members.me;
    if (!botMember?.permissions.has(PermissionsBitField.Flags.ManageRoles)) return [];

    const kandidatEntries = Object.entries(levelRoles)
        .map(([lvl, roleId]) => [Number(lvl), roleId])
        .filter(([lvl, roleId]) => Number.isInteger(lvl) && lvl > 0 && lvl <= targetLevel && typeof roleId === 'string')
        .sort((a, b) => a[0] - b[0]);

    const rolesToAdd = [];
    for (const [, roleId] of kandidatEntries) {
        const role = member.guild.roles.cache.get(roleId) || await member.guild.roles.fetch(roleId).catch(() => null);
        if (!role || role.managed) continue;
        if (role.position >= botMember.roles.highest.position) continue;
        if (member.roles.cache.has(role.id)) continue;
        rolesToAdd.push(role);
    }
    if (!rolesToAdd.length) return [];
    try {
        await member.roles.add(rolesToAdd, `Level ${targetLevel} reward`);
        return rolesToAdd;
    } catch (error) {
        console.error(`Gagal memberikan level role ke ${member.id} di server ${member.guild.id}:`, error);
        return [];
    }
}

async function tambahXpPemain(member, pemain, jumlahXp, notifyChannel = null) {
    if (!pemain || !Number.isFinite(jumlahXp) || jumlahXp <= 0) return { naikLevel: false, newRoles: [], xpDiterima: 0 };
    const boostAktif = Number(pemain.xpBoostUntil || 0) > Date.now();
    const xpFinal = Math.floor(jumlahXp) * (boostAktif ? 2 : 1);
    pemain.xp = (pemain.xp || 0) + xpFinal;
    let naikLevel = false;
    while (pemain.xp >= xpUntukLevel(pemain.level)) {
        pemain.xp -= xpUntukLevel(pemain.level);
        pemain.level++;
        naikLevel = true;
    }
    simpanOwoState();
    if (!naikLevel) return { naikLevel: false, newRoles: [], xpDiterima: xpFinal };

    const newRoles = member ? await berikanRoleLevelJikaAda(member, pemain.level) : [];
    if (notifyChannel && member) {
        const roleLine = newRoles.length
            ? `\n🎖️ Role hadiah terbuka: ${newRoles.map(role => `${role}`).join(', ')}`
            : '';
        const embed = new EmbedBuilder()
            .setColor(THEME_COLOR)
            .setTitle('🎉 Level naik!')
            .setDescription(`${member} mencapai **Level ${pemain.level}**!${roleLine}`)
            .setThumbnail(member.user.displayAvatarURL({ size: 256 }))
            .setFooter({ text: `XP menuju level berikutnya: ${pemain.xp}/${xpUntukLevel(pemain.level)}` })
            .setTimestamp();
        try {
            await notifyChannel.send({ embeds: [embed] });
        } catch (error) {
            console.error('Gagal mengirim pengumuman level:', error);
        }
    }
    return { naikLevel: true, newRoles, xpDiterima: xpFinal };
}

async function berikanXP(message, pemain) {
    if (message.content.trim().length < 4) return;
    const sekarang = Date.now();
    if (sekarang - (pemain.lastXpAt || 0) < 60000) return;
    pemain.lastXpAt = sekarang;
    pemain.stats.messages = (pemain.stats.messages || 0) + 1;
    catatProgresQuest(pemain, 'chat', 1);
    const tambahanXp = 10 + Math.floor(Math.random() * 11);
    await tambahXpPemain(message.member, pemain, tambahanXp, message.channel);
}

async function prosesTickVoiceXP() {
    for (const guild of client.guilds.cache.values()) {
        try {
            const serverData = ambilDataServer(guild.id);
            for (const channel of guild.channels.cache.values()) {
                if (!channel || ![ChannelType.GuildVoice, ChannelType.GuildStageVoice].includes(channel.type)) continue;
                if (guild.afkChannelId && channel.id === guild.afkChannelId) continue;
                const eligibleMembers = [...channel.members.values()].filter(m =>
                    m?.user &&
                    !m.user.bot &&
                    !m.voice?.selfDeaf &&
                    !m.voice?.serverDeaf &&
                    !serverData.users?.[m.id]?.afk
                );
                if (eligibleMembers.length < 2) continue;
                for (const member of eligibleMembers) {
                    const pemain = ambilDataPemain(serverData, member.id, guild.id);
                    await tambahXpPemain(member, pemain, 15, null);
                }
            }
        } catch (error) {
            console.error(`Gagal memproses voice XP di server ${guild?.id}:`, error);
        }
    }
}

// ==========================================
// FITUR RANK CARD BERGAMBAR & LEVEL ROLE REWARD
// ==========================================
function gambarKotakMelengkung(ctx, x, y, width, height, radius) {
    const r = Math.min(radius, width / 2, height / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + width - r, y);
    ctx.quadraticCurveTo(x + width, y, x + width, y + r);
    ctx.lineTo(x + width, y + height - r);
    ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
    ctx.lineTo(x + r, y + height);
    ctx.quadraticCurveTo(x, y + height, x, y + height - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
}

function potongTeksCanvas(ctx, text, maxWidth) {
    const str = String(text || '');
    if (ctx.measureText(str).width <= maxWidth) return str;
    let out = str;
    while (out.length > 1 && ctx.measureText(`${out}...`).width > maxWidth) {
        out = out.slice(0, -1);
    }
    return `${out}...`;
}

function hitungPeringkatServer(serverData, targetUserId) {
    const entries = Object.entries(serverData?.users || {})
        .filter(([, data]) => data && typeof data === 'object')
        .sort((a, b) => {
            const levelDiff = (b[1].level || 0) - (a[1].level || 0);
            if (levelDiff !== 0) return levelDiff;
            return (b[1].xp || 0) - (a[1].xp || 0);
        });
    const idx = entries.findIndex(([id]) => id === targetUserId);
    return {
        rank: idx >= 0 ? idx + 1 : entries.length + 1,
        totalUsers: Math.max(entries.length, 1),
        sorted: entries
    };
}

function ambilRoleHadiahTertinggi(guild, serverData, level) {
    const levelRoles = serverData?.settings?.levelRoles || {};
    const unlocked = Object.entries(levelRoles)
        .map(([lvl, roleId]) => [Number(lvl), roleId])
        .filter(([lvl]) => Number.isInteger(lvl) && lvl <= level)
        .sort((a, b) => b[0] - a[0]);
    for (const [lvl, roleId] of unlocked) {
        const role = guild.roles.cache.get(roleId);
        if (role) return { level: lvl, role };
    }
    return null;
}

async function buatGambarRankCard({ member, pemain, rank, saldo, highestReward = null }) {
    const tema = RANK_THEMES[pemain?.rankTheme] || RANK_THEMES.pink;
    const width = 880;
    const height = 260;
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d');

    const bgGrad = ctx.createLinearGradient(0, 0, width, height);
    bgGrad.addColorStop(0, tema.bg1);
    bgGrad.addColorStop(0.55, tema.bg2);
    bgGrad.addColorStop(1, tema.bg3);
    ctx.fillStyle = bgGrad;
    gambarKotakMelengkung(ctx, 0, 0, width, height, 24);
    ctx.fill();

    const pinkGlow = ctx.createRadialGradient(140, 120, 10, 140, 120, 260);
    pinkGlow.addColorStop(0, tema.glow1);
    pinkGlow.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = pinkGlow;
    ctx.fillRect(0, 0, width, height);

    const violetGlow = ctx.createRadialGradient(780, 40, 10, 780, 40, 260);
    violetGlow.addColorStop(0, tema.glow2);
    violetGlow.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = violetGlow;
    ctx.fillRect(0, 0, width, height);

    ctx.strokeStyle = tema.border;
    ctx.lineWidth = 3;
    gambarKotakMelengkung(ctx, 1.5, 1.5, width - 3, height - 3, 24);
    ctx.stroke();

    // Inner dark glass panel
    ctx.fillStyle = 'rgba(15, 17, 28, 0.65)';
    gambarKotakMelengkung(ctx, 22, 22, width - 44, height - 44, 18);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Avatar
    const avatarSize = 148;
    const avatarX = 48;
    const avatarY = 56;
    const centerX = avatarX + avatarSize / 2;
    const centerY = avatarY + avatarSize / 2;

    ctx.save();
    ctx.beginPath();
    ctx.arc(centerX, centerY, avatarSize / 2 + 6, 0, Math.PI * 2);
    ctx.fillStyle = tema.accent;
    ctx.fill();
    ctx.restore();

    let avatarLoaded = false;
    try {
        const avatarUrl = member.user.displayAvatarURL({ extension: 'png', size: 256 });
        const response = await fetch(avatarUrl, { signal: AbortSignal.timeout(8000) });
        if (response.ok) {
            const buffer = Buffer.from(await response.arrayBuffer());
            const img = await loadImage(buffer);
            ctx.save();
            ctx.beginPath();
            ctx.arc(centerX, centerY, avatarSize / 2, 0, Math.PI * 2);
            ctx.closePath();
            ctx.clip();
            ctx.drawImage(img, avatarX, avatarY, avatarSize, avatarSize);
            ctx.restore();
            avatarLoaded = true;
        }
    } catch (error) {
        console.error('Gagal memuat avatar untuk Rank Card:', error);
    }

    if (!avatarLoaded) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(centerX, centerY, avatarSize / 2, 0, Math.PI * 2);
        ctx.fillStyle = '#2b2d42';
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 56px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText((member.displayName || 'U').slice(0, 1).toUpperCase(), centerX, centerY);
        ctx.restore();
    }

    // Header: Display name & badges
    const textStartX = 228;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';

    // Top-right Rank & Level Badges
    const levelLabel = `LEVEL ${pemain.level}`;
    const rankLabel = `RANK #${rank}`;
    ctx.font = 'bold 20px sans-serif';
    const levelBadgeW = ctx.measureText(levelLabel).width + 32;
    const rankBadgeW = ctx.measureText(rankLabel).width + 32;
    const badgeH = 38;
    const levelBadgeX = width - 44 - levelBadgeW;
    const rankBadgeX = levelBadgeX - 12 - rankBadgeW;
    const badgeY = 44;

    ctx.fillStyle = tema.accent;
    gambarKotakMelengkung(ctx, levelBadgeX, badgeY, levelBadgeW, badgeH, 12);
    ctx.fill();
    ctx.fillStyle = tema.badgeText;
    ctx.fillText(levelLabel, levelBadgeX + 16, badgeY + 26);

    ctx.fillStyle = 'rgba(255, 255, 255, 0.1)';
    gambarKotakMelengkung(ctx, rankBadgeX, badgeY, rankBadgeW, badgeH, 12);
    ctx.fill();
    ctx.strokeStyle = tema.badgeBorder;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.fillText(rankLabel, rankBadgeX + 16, badgeY + 26);

    // Display name
    const maxNameWidth = Math.max(180, rankBadgeX - textStartX - 16);
    ctx.font = 'bold 32px sans-serif';
    ctx.fillStyle = '#ffffff';
    ctx.fillText(potongTeksCanvas(ctx, member.displayName, maxNameWidth), textStartX, 74);

    ctx.font = '18px sans-serif';
    ctx.fillStyle = '#a6adc8';
    ctx.fillText(potongTeksCanvas(ctx, `@${member.user.username}`, maxNameWidth), textStartX, 102);

    // Reward role & quick stats
    const rewardText = highestReward
        ? `★ ${highestReward.role.name} (Lv.${highestReward.level})`
        : `${tema.name} • Little Nook`;
    ctx.font = 'bold 17px sans-serif';
    const rewardChipW = Math.min(340, ctx.measureText(rewardText).width + 26);
    ctx.fillStyle = tema.chipBg;
    gambarKotakMelengkung(ctx, textStartX, 118, rewardChipW, 30, 9);
    ctx.fill();
    ctx.strokeStyle = tema.chipBorder;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = tema.chipText;
    ctx.fillText(potongTeksCanvas(ctx, rewardText, rewardChipW - 20), textStartX + 13, 139);

    ctx.font = '17px sans-serif';
    ctx.fillStyle = '#cdd6f4';
    const boostBadge = Number(pemain?.xpBoostUntil || 0) > Date.now() ? '   •   ⚡ 2x EXP' : '';
    const statsLine = `Pesan: ${formatUang(pemain.stats.messages || 0)}   •   Kerja: ${formatUang(pemain.stats.works || 0)}   •   Saldo: ${saldoTidakTerbatas(member.id) ? 'Unlimited' : `${formatUang(saldo)} koin`}${boostBadge}`;
    ctx.fillText(potongTeksCanvas(ctx, statsLine, width - 44 - textStartX), textStartX, 174);

    // XP Bar
    const xpTarget = xpUntukLevel(pemain.level);
    const ratio = Math.max(0, Math.min(1, xpTarget > 0 ? pemain.xp / xpTarget : 0));
    const percent = Math.round(ratio * 100);
    const barX = textStartX;
    const barY = 196;
    const barW = width - 46 - barX;
    const barH = 26;

    ctx.fillStyle = '#25273d';
    gambarKotakMelengkung(ctx, barX, barY, barW, barH, 13);
    ctx.fill();

    if (ratio > 0) {
        const fillW = Math.max(barH, Math.round(barW * ratio));
        const barGrad = ctx.createLinearGradient(barX, barY, barX + fillW, barY);
        barGrad.addColorStop(0, tema.accent);
        barGrad.addColorStop(1, tema.accentLight);
        ctx.fillStyle = barGrad;
        gambarKotakMelengkung(ctx, barX, barY, fillW, barH, 13);
        ctx.fill();
    }

    ctx.font = 'bold 15px sans-serif';
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.fillText(`${formatUang(pemain.xp)} / ${formatUang(xpTarget)} EXP (${percent}%)`, barX + barW / 2, barY + 18);

    return canvas.toBuffer('image/png');
}

function buatEmbedLeaderboardLevel(guild, serverData, page = 0) {
    const { sorted } = hitungPeringkatServer(serverData, '');
    const perPage = 10;
    const totalPages = Math.max(1, Math.ceil(sorted.length / perPage));
    const safePage = Math.max(0, Math.min(page, totalPages - 1));
    const slice = sorted.slice(safePage * perPage, (safePage + 1) * perPage);
    const medali = ['🥇', '🥈', '🥉'];
    const lines = slice.map(([id, data], idx) => {
        const pos = safePage * perPage + idx;
        return `${medali[pos] || `**#${pos + 1}**`} <@${id}> — **Level ${data.level || 0}** (${formatUang(data.xp || 0)}/${formatUang(xpUntukLevel(data.level || 0))} EXP)`;
    }).join('\n') || 'Belum ada anggota yang memiliki EXP.';
    return {
        totalPages,
        safePage,
        embed: new EmbedBuilder()
            .setColor(THEME_COLOR)
            .setTitle(`🏆 Leaderboard Level — ${guild.name}`)
            .setDescription(lines)
            .setFooter({ text: `Halaman ${safePage + 1}/${totalPages} • Total ${sorted.length} anggota tercatat` })
            .setTimestamp()
    };
}

function buatKomponenLeaderboardLevel(guildId, page, totalPages) {
    return [new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(`rank:lb:${guildId}:${page - 1}`)
            .setLabel('◀️ Sebelumnya')
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(page <= 0),
        new ButtonBuilder()
            .setCustomId(`rank:lb:${guildId}:${page + 1}`)
            .setLabel('Berikutnya ▶️')
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(page >= totalPages - 1)
    )];
}

function buatEmbedDaftarLevelRole(guild, serverData) {
    const entries = Object.entries(serverData.settings.levelRoles || {})
        .map(([lvl, roleId]) => [Number(lvl), roleId])
        .filter(([lvl, roleId]) => Number.isInteger(lvl) && lvl > 0 && typeof roleId === 'string')
        .sort((a, b) => a[0] - b[0]);
    const lines = entries.map(([lvl, roleId]) => {
        const role = guild.roles.cache.get(roleId);
        return `• **Level ${lvl}** → ${role ? `${role}` : `Role terhapus (\`${roleId}\`)`}`;
    });
    return new EmbedBuilder()
        .setColor(THEME_COLOR)
        .setTitle(`🎖️ Level Role Rewards — ${guild.name}`)
        .setDescription(lines.length ? lines.join('\n') : 'Belum ada Level Role Reward yang diatur.\nAdmin dapat menambahkannya melalui menu di bawah atau `ltn levelrole tambah <level> @role`.')
        .setFooter({ text: `${entries.length} milestone level aktif` })
        .setTimestamp();
}

function buatKomponenPanelLevelRole(guildId, serverData) {
    const rows = [
        new ActionRowBuilder().addComponents(
            new RoleSelectMenuBuilder()
                .setCustomId(`levelrole:pick:${guildId}`)
                .setPlaceholder('Pilih role untuk ditambahkan sebagai Level Reward...')
                .setMinValues(1)
                .setMaxValues(1)
        )
    ];
    const entries = Object.entries(serverData.settings.levelRoles || {})
        .map(([lvl, roleId]) => [Number(lvl), roleId])
        .filter(([lvl]) => Number.isInteger(lvl) && lvl > 0)
        .sort((a, b) => a[0] - b[0])
        .slice(0, 25);
    if (entries.length) {
        rows.push(new ActionRowBuilder().addComponents(
            new StringSelectMenuBuilder()
                .setCustomId(`levelrole:remove:${guildId}`)
                .setPlaceholder('Hapus milestone Level Role...')
                .addOptions(...entries.map(([lvl, roleId]) => ({
                    label: `Hapus Level ${lvl}`,
                    value: String(lvl),
                    description: `Lepas reward role ID ${roleId}`.slice(0, 100),
                    emoji: '🗑️'
                })))
        ));
    }
    return rows;
}

// ==========================================
// FITUR GIVEAWAY INTERAKTIF
// ==========================================
function pilihPemenangGiveaway(entrants, count, excludeIds = []) {
    const unique = [...new Set(entrants.filter(Boolean))];
    const preferred = unique.filter(id => !excludeIds.includes(id));
    const pool = preferred.length >= count ? preferred : unique;
    const shuffled = [...pool];
    for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    return shuffled.slice(0, Math.min(count, shuffled.length));
}

function buatEmbedGiveaway(giveaway) {
    const ended = Boolean(giveaway.ended);
    const endsUnix = Math.floor(giveaway.endsAt / 1000);
    const winnerText = giveaway.winners?.length
        ? giveaway.winners.map(id => `<@${id}>`).join(', ')
        : 'Tidak ada peserta';
    const embed = new EmbedBuilder()
        .setColor(ended ? (giveaway.winners?.length ? SUCCESS_COLOR : ERROR_COLOR) : THEME_COLOR)
        .setTitle(`${ended ? '🎊 GIVEAWAY SELESAI' : '🎉 GIVEAWAY'} — ${giveaway.prize}`.slice(0, 256))
        .setDescription(
            `${giveaway.description ? `${giveaway.description}\n\n` : ''}` +
            (ended
                ? 'Giveaway ini telah berakhir. Terima kasih sudah berpartisipasi!'
                : 'Klik tombol **🎉 Ikut Giveaway** di bawah untuk bergabung! Klik lagi jika ingin batal.')
        )
        .addFields(
            ended
                ? { name: '🏆 Pemenang', value: winnerText, inline: true }
                : { name: '🏆 Jumlah Pemenang', value: `**${giveaway.winnerCount}** orang`, inline: true },
            { name: '👥 Peserta', value: `**${giveaway.entrants.length}** orang`, inline: true },
            { name: ended ? '📅 Selesai' : '⏰ Berakhir', value: `<t:${endsUnix}:R>\n(<t:${endsUnix}:f>)`, inline: true },
            { name: '🎙️ Host', value: `<@${giveaway.hostId}>`, inline: false }
        )
        .setFooter({ text: `ID: ${giveaway.id}` })
        .setTimestamp(giveaway.endsAt);
    return embed;
}

function buatKomponenGiveaway(giveaway) {
    if (giveaway.ended) {
        return [new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setCustomId(`giveaway:join:${giveaway.guildId}:${giveaway.id}`)
                .setLabel(`Giveaway Selesai (${giveaway.entrants.length})`)
                .setEmoji('🎉')
                .setStyle(ButtonStyle.Secondary)
                .setDisabled(true),
            new ButtonBuilder()
                .setCustomId(`giveaway:reroll:${giveaway.guildId}:${giveaway.id}`)
                .setLabel('Reroll Pemenang')
                .setEmoji('🎲')
                .setStyle(ButtonStyle.Primary)
        )];
    }
    return [new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(`giveaway:join:${giveaway.guildId}:${giveaway.id}`)
            .setLabel(`Ikut Giveaway (${giveaway.entrants.length})`)
            .setEmoji('🎉')
            .setStyle(ButtonStyle.Primary),
        new ButtonBuilder()
            .setCustomId(`giveaway:end:${giveaway.guildId}:${giveaway.id}`)
            .setLabel('Akhiri')
            .setEmoji('⏹️')
            .setStyle(ButtonStyle.Secondary)
    )];
}

async function selesaikanGiveaway(guildId, giveawayId) {
    const existingTimer = giveawayTimers.get(giveawayId);
    if (existingTimer) {
        clearTimeout(existingTimer);
        giveawayTimers.delete(giveawayId);
    }
    const server = ambilDataServer(guildId);
    const giveaway = server.giveaways[giveawayId];
    if (!giveaway || giveaway.ended) return { ok: false, error: 'Giveaway tidak ditemukan atau sudah berakhir.' };

    const winners = pilihPemenangGiveaway(giveaway.entrants || [], giveaway.winnerCount || 1);
    giveaway.ended = true;
    giveaway.endedAt = Date.now();
    giveaway.winners = winners;
    simpanOwoState();

    const channel = await client.channels.fetch(giveaway.channelId).catch(() => null);
    if (channel?.isTextBased()) {
        const msg = await channel.messages.fetch(giveaway.messageId).catch(() => null);
        if (msg) {
            await kirimDenganRetry(() => msg.edit({
                embeds: [buatEmbedGiveaway(giveaway)],
                components: buatKomponenGiveaway(giveaway)
            }), { maxAttempts: 2, label: `Giveaway edit ${giveawayId}` }).catch(error => console.error(`Gagal memperbarui pesan giveaway ${giveawayId}:`, error));
        }
        const announceText = winners.length
            ? `🎊 **GIVEAWAY SELESAI!** Selamat kepada ${winners.map(id => `<@${id}>`).join(', ')} telah memenangkan **${giveaway.prize}**!`
            : `⚠️ Giveaway **${giveaway.prize}** berakhir tanpa peserta.`;
        await kirimDenganRetry(() => channel.send({
            content: announceText,
            reply: msg ? { messageReference: msg.id, failIfNotExists: false } : undefined
        }), { maxAttempts: 2, label: `Giveaway announce ${giveawayId}` }).catch(error => console.error(`Gagal mengumumkan pemenang giveaway ${giveawayId}:`, error));
    }
    return { ok: true, giveaway, winners };
}

async function rerollGiveaway(guildId, giveawayId) {
    const server = ambilDataServer(guildId);
    const giveaway = server.giveaways[giveawayId];
    if (!giveaway) return { ok: false, error: 'Giveaway tidak ditemukan.' };
    if (!giveaway.ended) return { ok: false, error: 'Giveaway ini masih berjalan.' };
    if (!giveaway.entrants?.length) return { ok: false, error: 'Tidak ada peserta untuk di-reroll.' };

    const winners = pilihPemenangGiveaway(giveaway.entrants, giveaway.winnerCount || 1, giveaway.winners || []);
    giveaway.winners = winners;
    simpanOwoState();

    const channel = await client.channels.fetch(giveaway.channelId).catch(() => null);
    if (channel?.isTextBased()) {
        const msg = await channel.messages.fetch(giveaway.messageId).catch(() => null);
        if (msg) {
            await msg.edit({
                embeds: [buatEmbedGiveaway(giveaway)],
                components: buatKomponenGiveaway(giveaway)
            }).catch(() => null);
        }
        await channel.send({
            content: `🎲 **REROLL GIVEAWAY!** Pemenang baru untuk **${giveaway.prize}**: ${winners.map(id => `<@${id}>`).join(', ')}!`,
            reply: msg ? { messageReference: msg.id, failIfNotExists: false } : undefined
        }).catch(() => null);
    }
    return { ok: true, giveaway, winners };
}

function jadwalkanGiveaway(giveaway) {
    if (!giveaway || giveaway.ended) return;
    const prevTimer = giveawayTimers.get(giveaway.id);
    if (prevTimer) clearTimeout(prevTimer);
    const sisa = giveaway.endsAt - Date.now();
    if (sisa <= 0) {
        void selesaikanGiveaway(giveaway.guildId, giveaway.id);
        return;
    }
    const timer = setTimeout(() => {
        giveawayTimers.delete(giveaway.id);
        if (giveaway.endsAt - Date.now() > 0) jadwalkanGiveaway(giveaway);
        else void selesaikanGiveaway(giveaway.guildId, giveaway.id);
    }, Math.min(sisa, 2147480000));
    giveawayTimers.set(giveaway.id, timer);
}

function pulihkanJadwalGiveaway() {
    for (const server of Object.values(owoState.servers || {})) {
        if (!server?.giveaways || typeof server.giveaways !== 'object') continue;
        for (const giveaway of Object.values(server.giveaways)) {
            if (giveaway && !giveaway.ended) jadwalkanGiveaway(giveaway);
        }
    }
}

async function buatDanKirimGiveaway({ guild, channel, hostId, durationText, winnerCountRaw, prize, description = '' }) {
    const durasiMs = parseDurasi(durationText);
    if (!durasiMs || durasiMs < 10000 || durasiMs > 30 * 86400000) {
        return { ok: false, error: 'Durasi giveaway harus antara `10s` hingga `30d` (contoh: `30m`, `2h`, `1d`).' };
    }
    const winnerCount = Number(winnerCountRaw);
    if (!Number.isInteger(winnerCount) || winnerCount < 1 || winnerCount > 20) {
        return { ok: false, error: 'Jumlah pemenang harus angka antara `1` sampai `20`.' };
    }
    const cleanPrize = (prize || '').trim().slice(0, 150);
    if (!cleanPrize) {
        return { ok: false, error: 'Masukkan nama hadiah giveaway.' };
    }
    if (!channel?.isTextBased()) {
        return { ok: false, error: 'Channel giveaway tujuan tidak valid.' };
    }
    const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
    const giveaway = {
        id,
        guildId: guild.id,
        channelId: channel.id,
        messageId: null,
        hostId,
        prize: cleanPrize,
        description: (description || '').trim().slice(0, 500),
        winnerCount,
        endsAt: Date.now() + durasiMs,
        ended: false,
        entrants: [],
        winners: [],
        createdAt: Date.now()
    };
    let sent;
    try {
        sent = await channel.send({
            embeds: [buatEmbedGiveaway(giveaway)],
            components: buatKomponenGiveaway(giveaway)
        });
    } catch (error) {
        console.error(`Gagal mengirim giveaway ke channel ${channel.id}:`, error);
        return { ok: false, error: 'Gagal mengirim giveaway. Periksa izin Send Messages & Embed Links bot di channel tersebut.' };
    }
    giveaway.messageId = sent.id;
    const server = ambilDataServer(guild.id);
    server.giveaways[id] = giveaway;
    simpanOwoState();
    jadwalkanGiveaway(giveaway);
    return { ok: true, giveaway, message: sent };
}

function buatModalGiveaway(guildId, channelId) {
    return new ModalBuilder()
        .setCustomId(`giveaway:create-modal:${guildId}:${channelId}`)
        .setTitle('Buat Giveaway Baru')
        .addComponents(
            new ActionRowBuilder().addComponents(
                new TextInputBuilder()
                    .setCustomId('duration')
                    .setLabel('Durasi (contoh: 10m, 2h, 1d)')
                    .setPlaceholder('1h')
                    .setStyle(TextInputStyle.Short)
                    .setRequired(true)
                    .setMaxLength(10)
            ),
            new ActionRowBuilder().addComponents(
                new TextInputBuilder()
                    .setCustomId('winners')
                    .setLabel('Jumlah pemenang (1 - 20)')
                    .setPlaceholder('1')
                    .setStyle(TextInputStyle.Short)
                    .setRequired(true)
                    .setMaxLength(2)
            ),
            new ActionRowBuilder().addComponents(
                new TextInputBuilder()
                    .setCustomId('prize')
                    .setLabel('Hadiah giveaway')
                    .setPlaceholder('Nitro Basic / 50.000 Koin / Role Spesial')
                    .setStyle(TextInputStyle.Short)
                    .setRequired(true)
                    .setMaxLength(150)
            ),
            new ActionRowBuilder().addComponents(
                new TextInputBuilder()
                    .setCustomId('description')
                    .setLabel('Catatan / Syarat (opsional)')
                    .setPlaceholder('Tulis keterangan tambahan jika ada...')
                    .setStyle(TextInputStyle.Paragraph)
                    .setRequired(false)
                    .setMaxLength(400)
            )
        );
}

// ==========================================
// FITUR MINI-GAME WORK INTERAKTIF
// ==========================================
function acakArray(items) {
    const arr = [...items];
    for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
}

const WORK_SHIFT_GENERATORS = [
    () => {
        const orders = [
            { label: 'Matcha Latte Dingin', emoji: '🍵' },
            { label: 'Caramel Macchiato', emoji: '☕' },
            { label: 'Strawberry Milkshake', emoji: '🍓' },
            { label: 'Americano Es', emoji: '🧊' }
        ];
        const target = orders[Math.floor(Math.random() * orders.length)];
        return {
            jobTitle: 'Barista Kafe Little Nook',
            emoji: '☕',
            prompt: `Pelanggan memesan **${target.label}**!\nKlik tombol minuman yang tepat sebelum pesanan dingin.`,
            options: acakArray(orders.map(o => ({ label: o.label, emoji: o.emoji, correct: o.label === target.label }))),
            correctText: target.label
        };
    },
    () => {
        const items = [
            { total: '17.500', bayar: '20.000', kembalian: '2.500' },
            { total: '34.000', bayar: '50.000', kembalian: '16.000' },
            { total: '12.500', bayar: '15.000', kembalian: '2.500' },
            { total: '42.000', bayar: '50.000', kembalian: '8.000' }
        ];
        const picked = items[Math.floor(Math.random() * items.length)];
        const decoys = ['1.500', '3.500', '5.000', '6.000', '12.000', '18.000'].filter(v => v !== picked.kembalian).slice(0, 3);
        const options = acakArray([
            { label: `${picked.kembalian} koin`, emoji: '💵', correct: true },
            ...decoys.map(v => ({ label: `${v} koin`, emoji: '💵', correct: false }))
        ]);
        return {
            jobTitle: 'Kasir Toko Little Nook',
            emoji: '🧁',
            prompt: `Total belanja pelanggan **${picked.total}**, dibayar **${picked.bayar}**.\nBerapa kembalian yang harus kamu berikan?`,
            options,
            correctText: `${picked.kembalian} koin`
        };
    },
    () => {
        const tasks = [
            { code: '503 Cache Penuh', fix: 'Bersihkan Cache', emoji: '🧹' },
            { code: '408 Request Timeout', fix: 'Restart Koneksi', emoji: '🔌' },
            { code: '429 Terlalu Banyak Request', fix: 'Aktifkan Rate Limit', emoji: '🚦' },
            { code: '502 Gateway Error', fix: 'Periksa Proxy Node', emoji: '🛠️' }
        ];
        const picked = tasks[Math.floor(Math.random() * tasks.length)];
        return {
            jobTitle: 'Teknisi Server',
            emoji: '🛠️',
            prompt: `Alert sistem muncul: **${picked.code}**!\nPilih tindakan perbaikan yang tepat sekarang.`,
            options: acakArray(tasks.map(t => ({ label: t.fix, emoji: t.emoji, correct: t.code === picked.code }))),
            correctText: picked.fix
        };
    },
    () => {
        const pairs = [
            { animal: 'Kelinci', food: 'Wortel Segar', emoji: '🥕' },
            { animal: 'Panda', food: 'Bambu Muda', emoji: '🎋' },
            { animal: 'Rubah', food: 'Ikan Panggang', emoji: '🐟' },
            { animal: 'Naga', food: 'Daging Pedas', emoji: '🍖' }
        ];
        const picked = pairs[Math.floor(Math.random() * pairs.length)];
        return {
            jobTitle: 'Penjaga Zoo Little Nook',
            emoji: '🐾',
            prompt: `Waktu makan tiba! **${picked.animal}** sedang lapar.\nPilih makanan yang cocok untuknya.`,
            options: acakArray(pairs.map(p => ({ label: p.food, emoji: p.emoji, correct: p.animal === picked.animal }))),
            correctText: picked.food
        };
    },
    () => {
        const routes = [
            { dest: 'Blok B-04 • Lantai 2', gate: 'Pintu Timur', emoji: '🧭' },
            { dest: 'Menara Utara • Ruang 7', gate: 'Lift Utama', emoji: '🛗' },
            { dest: 'Gudang Selatan • Dermaga', gate: 'Jalur Kargo', emoji: '🚚' },
            { dest: 'Taman Kota • Paviliun', gate: 'Gerbang Barat', emoji: '🌳' }
        ];
        const picked = routes[Math.floor(Math.random() * routes.length)];
        return {
            jobTitle: 'Kurir Ekspres',
            emoji: '📦',
            prompt: `Paket prioritas menuju **${picked.dest}**!\nPilih jalur pengantaran yang tepat.`,
            options: acakArray(routes.map(r => ({ label: r.gate, emoji: r.emoji, correct: r.dest === picked.dest }))),
            correctText: picked.gate
        };
    }
];

function buatEmbedShiftWork(member, shift, statusText = null, color = THEME_COLOR) {
    return new EmbedBuilder()
        .setColor(color)
        .setAuthor({ name: `${shift.emoji} SHIFT KERJA  •  ${shift.jobTitle}`, iconURL: member.user.displayAvatarURL({ size: 128 }) })
        .setDescription(statusText || `${shift.prompt}\n\n⏳ Selesaikan pilihanmu dalam **25 detik**!`)
        .setFooter({ text: `Pekerja: ${member.displayName} • Cooldown shift 1 menit` })
        .setTimestamp();
}

function buatTombolShiftWork(shiftId, options, disabled = false, chosenIndex = null) {
    return [new ActionRowBuilder().addComponents(
        ...options.map((opt, idx) => {
            let style = ButtonStyle.Secondary;
            if (disabled) {
                if (opt.correct) style = ButtonStyle.Success;
                else if (chosenIndex === idx) style = ButtonStyle.Danger;
            }
            return new ButtonBuilder()
                .setCustomId(`work:ans:${shiftId}:${idx}`)
                .setLabel(opt.label)
                .setEmoji(opt.emoji)
                .setStyle(style)
                .setDisabled(disabled);
        })
    )];
}

async function mulaiShiftWork({ guild, member, pemain, replyFn, xpChannel = null }) {
    const sekarang = Date.now();
    const sisa = COOLDOWN_WORK - (sekarang - (pemain.lastWork || 0));
    if (sisa > 0) {
        const siapUnix = Math.ceil((sekarang + sisa) / 1000);
        return replyFn({ content: `⏳ Kamu baru saja menyelesaikan shift kerja. Istirahat sebentar dan kerja lagi <t:${siapUnix}:R>.` });
    }

    pemain.lastWork = sekarang;
    simpanOwoState();

    const scenario = WORK_SHIFT_GENERATORS[Math.floor(Math.random() * WORK_SHIFT_GENERATORS.length)]();
    const shiftId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
    const shift = {
        id: shiftId,
        guildId: guild.id,
        userId: member.id,
        xpChannelId: xpChannel?.id || null,
        resolved: false,
        ...scenario,
        timeout: null
    };
    activeWorkShifts.set(shiftId, shift);

    const sentMsg = await replyFn({
        embeds: [buatEmbedShiftWork(member, shift)],
        components: buatTombolShiftWork(shiftId, shift.options, false)
    });

    shift.timeout = setTimeout(async () => {
        try {
            const current = activeWorkShifts.get(shiftId);
            if (!current || current.resolved) return;
            current.resolved = true;
            activeWorkShifts.delete(shiftId);
            const expiredEmbed = buatEmbedShiftWork(
                member,
                current,
                `⏱️ Waktu shift habis! Tidak ada gaji yang diberikan kali ini.\nJawaban yang benar tadi adalah **${current.correctText}**.`,
                ERROR_COLOR
            );
            if (sentMsg && typeof sentMsg.edit === 'function') {
                await sentMsg.edit({
                    embeds: [expiredEmbed],
                    components: buatTombolShiftWork(shiftId, current.options, true, null)
                }).catch(() => null);
            }
        } catch (error) {
            console.error('Gagal menyelesaikan timeout shift work:', error);
        }
    }, 25000);
    return sentMsg;
}

// ==========================================
// FITUR ANONYMOUS CONFESSIONS, POLL & REPLY THREAD
// ==========================================
const POLL_OPTION_EMOJIS = Object.freeze(['1️⃣', '2️⃣', '3️⃣', '4️⃣']);
const CONFESSION_MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const CONFESSION_IMAGE_MIME_TO_EXT = Object.freeze({
    'image/png': '.png',
    'image/jpeg': '.jpg',
    'image/jpg': '.jpg',
    'image/webp': '.webp',
    'image/gif': '.gif'
});
const CONFESSION_COLOR_PRESETS = Object.freeze([
    { label: 'Default Pink (#fd4ddf)', value: '#fd4ddf', description: 'Use the default pink border color', emoji: '🩷' },
    { label: 'Crimson Red (#ef4444)', value: '#ef4444', description: 'Bold red embed border', emoji: '❤️' },
    { label: 'Sunset Orange (#f97316)', value: '#f97316', description: 'Warm orange embed border', emoji: '🧡' },
    { label: 'Golden Yellow (#facc15)', value: '#facc15', description: 'Bright yellow embed border', emoji: '💛' },
    { label: 'Emerald Green (#2ecc71)', value: '#2ecc71', description: 'Fresh green embed border', emoji: '💚' },
    { label: 'Sky Blue (#38bdf8)', value: '#38bdf8', description: 'Light blue embed border', emoji: '🩵' },
    { label: 'Royal Purple (#a855f7)', value: '#a855f7', description: 'Vibrant purple embed border', emoji: '💜' },
    { label: 'Midnight Slate (#2b2d31)', value: '#2b2d31', description: 'Subtle dark embed border', emoji: '🖤' }
]);
const CONFESSION_COLOR_ALIASES = Object.freeze({
    pink: '#fd4ddf',
    default: '#fd4ddf',
    red: '#ef4444',
    merah: '#ef4444',
    orange: '#f97316',
    oranye: '#f97316',
    yellow: '#facc15',
    kuning: '#facc15',
    green: '#2ecc71',
    hijau: '#2ecc71',
    blue: '#38bdf8',
    biru: '#38bdf8',
    purple: '#a855f7',
    ungu: '#a855f7',
    dark: '#2b2d31',
    black: '#111827',
    hitam: '#111827',
    white: '#f8fafc',
    putih: '#f8fafc'
});

function teksMengandungKataFilter(serverData, teks) {
    if (!serverData || typeof teks !== 'string') return false;
    const kataFilter = [...filterData.globalWords, ...(serverData.filter?.words || [])];
    const teksNormal = ` ${normalisasiTeks(teks)} `;
    return kataFilter.some(kata => {
        const kataNormal = normalisasiTeks(kata);
        return kataNormal && teksNormal.includes(` ${kataNormal} `);
    });
}

function buatVoterHash(guildId, entryNumber, userId) {
    return crypto
        .createHash('sha256')
        .update(`${guildId}:${entryNumber}:${userId}`)
        .digest('hex')
        .slice(0, 16);
}

function normalisasiKodeWarnaHex(input) {
    if (typeof input !== 'string') return null;
    const trimmed = input.trim().toLowerCase();
    if (!trimmed) return null;
    if (CONFESSION_COLOR_ALIASES[trimmed]) return CONFESSION_COLOR_ALIASES[trimmed];
    const match = trimmed.match(/^#?([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (!match) return null;
    const hex = match[1];
    if (hex.length === 3) {
        return `#${hex[0]}${hex[0]}${hex[1]}${hex[1]}${hex[2]}${hex[2]}`;
    }
    return `#${hex}`;
}

function selesaikanWarnaConfession({ presetValue = null, customHex = '' } = {}) {
    const rawCustom = (customHex || '').trim();
    if (rawCustom) {
        const parsedCustom = normalisasiKodeWarnaHex(rawCustom);
        if (!parsedCustom) {
            return {
                ok: false,
                error: `Invalid custom color \`${rawCustom}\`. Enter a Hex code like \`#ff6b6b\` or leave it empty for default pink (\`${THEME_COLOR}\`).`
            };
        }
        return { ok: true, color: parsedCustom };
    }
    if (presetValue) {
        const parsedPreset = normalisasiKodeWarnaHex(presetValue);
        if (parsedPreset) return { ok: true, color: parsedPreset };
    }
    return { ok: true, color: THEME_COLOR };
}

function ambilEkstensiFotoConfession(attachment) {
    const contentType = (attachment?.contentType || '').split(';')[0].trim().toLowerCase();
    if (contentType) {
        if (CONFESSION_IMAGE_MIME_TO_EXT[contentType]) return CONFESSION_IMAGE_MIME_TO_EXT[contentType];
        return null;
    }
    const cleanName = (attachment?.name || '').split('?')[0].toLowerCase();
    const match = cleanName.match(/\.(png|jpe?g|webp|gif)$/);
    return match ? (match[1] === 'jpeg' ? '.jpg' : `.${match[1]}`) : null;
}

async function unduhLampiranFotoConfession(attachment, baseName = 'confess-photo') {
    if (!attachment) return { ok: true, media: null };
    const ext = ambilEkstensiFotoConfession(attachment);
    if (!ext) {
        return { ok: false, error: 'Only image files (PNG, JPG, JPEG, WEBP, GIF) can be attached.' };
    }
    if (Number.isFinite(attachment.size) && attachment.size > CONFESSION_MAX_IMAGE_BYTES) {
        return { ok: false, error: 'Image size must be 8 MB or smaller.' };
    }
    try {
        const response = await fetch(attachment.url, { signal: AbortSignal.timeout(15000) });
        if (!response.ok) {
            return { ok: false, error: 'Failed to download the attached image from Discord. Please try again.' };
        }
        const buffer = Buffer.from(await response.arrayBuffer());
        if (!buffer.length) {
            return { ok: false, error: 'The attached image appears to be empty.' };
        }
        if (buffer.length > CONFESSION_MAX_IMAGE_BYTES) {
            return { ok: false, error: 'Image size must be 8 MB or smaller.' };
        }
        return {
            ok: true,
            media: {
                buffer,
                fileName: `${baseName}${ext}`
            }
        };
    } catch (error) {
        console.error('Gagal mengunduh lampiran foto confession:', error);
        return { ok: false, error: 'Failed to process the attached image. Please try uploading it again.' };
    }
}

function ambilNilaiTextModal(fields, customId) {
    try {
        return fields.getTextInputValue(customId) || '';
    } catch {
        return '';
    }
}

function ambilNilaiSelectModal(fields, customId) {
    try {
        const values = fields.getStringSelectValues?.(customId);
        return Array.isArray(values) && values.length ? values[0] : null;
    } catch {
        return null;
    }
}

function ambilFotoUploadModal(fields, customId) {
    try {
        const files = fields.getUploadedFiles?.(customId);
        return files?.first?.() || null;
    } catch {
        return null;
    }
}

function buatLabelPresetWarnaConfession() {
    const select = new StringSelectMenuBuilder()
        .setCustomId('color_preset')
        .setPlaceholder(`Default Pink (${THEME_COLOR}) — optional`)
        .setRequired(false)
        .addOptions(
            ...CONFESSION_COLOR_PRESETS.map(preset =>
                new StringSelectMenuOptionBuilder()
                    .setLabel(preset.label)
                    .setValue(preset.value)
                    .setDescription(preset.description)
                    .setEmoji(preset.emoji)
            )
        );
    return new LabelBuilder()
        .setLabel('Border Color Preset (Optional)')
        .setDescription('Choose a border color or leave empty for default pink.')
        .setStringSelectMenuComponent(select);
}

function buatLabelHexWarnaConfession() {
    return new LabelBuilder()
        .setLabel('Custom Hex Color (Optional)')
        .setDescription('Overrides the preset if filled, e.g. #ff6b6b.')
        .setTextInputComponent(
            new TextInputBuilder()
                .setCustomId('color_hex')
                .setPlaceholder(`e.g. #ff6b6b (blank = preset or ${THEME_COLOR})`)
                .setStyle(TextInputStyle.Short)
                .setRequired(false)
                .setMaxLength(20)
        );
}

function buatLabelUploadFotoConfession() {
    return new LabelBuilder()
        .setLabel('Attach Photo (Optional)')
        .setDescription('Upload an image (PNG, JPG, WEBP, GIF up to 8 MB).')
        .setFileUploadComponent(
            new FileUploadBuilder()
                .setCustomId('photo')
                .setMaxValues(1)
                .setRequired(false)
        );
}

function buatBarisTombolConfession(guildId, entryNumber = null) {
    const buttons = [
        new ButtonBuilder()
            .setCustomId(`confess:open:${guildId}`)
            .setLabel('Submit a confession!')
            .setStyle(ButtonStyle.Primary),
        new ButtonBuilder()
            .setCustomId(`confess:poll:${guildId}`)
            .setLabel('Submit a poll!')
            .setStyle(ButtonStyle.Primary)
    ];
    if (entryNumber !== null) {
        buttons.push(
            new ButtonBuilder()
                .setCustomId(`confess:reply:${guildId}:${entryNumber}`)
                .setLabel('Reply')
                .setStyle(ButtonStyle.Secondary)
        );
    }
    return new ActionRowBuilder().addComponents(...buttons);
}

function buatEmbedPanelConfession() {
    return new EmbedBuilder()
        .setColor(THEME_COLOR)
        .setTitle('Anonymous Confessions')
        .setDescription(
            'Share your thoughts, photos, or start an anonymous poll using the buttons below.\n' +
            'You can attach a photo and customize the embed border color, or click **Reply** on any post to reply anonymously inside its thread.'
        );
}

function buatEmbedConfession(entryNumber, text, color = THEME_COLOR, imageAttachmentName = null) {
    const trimmed = (text || '').trim();
    const embed = new EmbedBuilder()
        .setColor(color || THEME_COLOR)
        .setTitle(`Anonymous Confession (#${entryNumber})`);
    if (trimmed) {
        const quoted = (trimmed.startsWith('"') && trimmed.endsWith('"')) ? trimmed : `"${trimmed}"`;
        embed.setDescription(quoted);
    }
    if (imageAttachmentName) {
        embed.setImage(`attachment://${imageAttachmentName}`);
    }
    return embed;
}

function buatEmbedPollConfession(entryNumber, poll) {
    const counts = poll.options.map((_, index) => 0);
    for (const optionIndex of Object.values(poll.votes || {})) {
        if (Number.isInteger(optionIndex) && optionIndex >= 0 && optionIndex < counts.length) {
            counts[optionIndex]++;
        }
    }
    const totalVotes = counts.reduce((sum, count) => sum + count, 0);
    const lines = poll.options.map((option, index) => {
        const count = counts[index];
        const percent = totalVotes > 0 ? Math.round((count / totalVotes) * 100) : 0;
        const filled = totalVotes > 0 ? Math.round((count / totalVotes) * 10) : 0;
        const bar = `${'🟪'.repeat(filled)}${'⬛'.repeat(10 - filled)}`;
        return `${POLL_OPTION_EMOJIS[index] || `**${index + 1}.**`} **${option}**\n${bar} **${percent}%** (${count} ${count === 1 ? 'vote' : 'votes'})`;
    }).join('\n\n');

    const embed = new EmbedBuilder()
        .setColor(poll.color || THEME_COLOR)
        .setTitle(`Anonymous Poll (#${entryNumber})`)
        .setDescription(`**${poll.question}**\n\n${lines}`)
        .setFooter({ text: `Total votes: ${totalVotes} • Votes are anonymous` });
    if (poll.imageAttachmentName) {
        embed.setImage(`attachment://${poll.imageAttachmentName}`);
    }
    return embed;
}

function buatKomponenPollConfession(guildId, entryNumber, poll) {
    const voteRow = new ActionRowBuilder().addComponents(
        ...poll.options.map((option, index) =>
            new ButtonBuilder()
                .setCustomId(`confess:vote:${guildId}:${entryNumber}:${index}`)
                .setEmoji(POLL_OPTION_EMOJIS[index] || '📊')
                .setLabel(option.slice(0, 70))
                .setStyle(ButtonStyle.Secondary)
        )
    );
    return [voteRow, buatBarisTombolConfession(guildId, entryNumber)];
}

function buatModalConfession(guildId) {
    return new ModalBuilder()
        .setCustomId(`confess:modal:${guildId}`)
        .setTitle('Submit a Confession')
        .addLabelComponents(
            new LabelBuilder()
                .setLabel('Your anonymous confession')
                .setDescription('Hidden from server members & admins. Optional if attaching a photo.')
                .setTextInputComponent(
                    new TextInputBuilder()
                        .setCustomId('content')
                        .setPlaceholder('Write your confession here... (or attach a photo below)')
                        .setStyle(TextInputStyle.Paragraph)
                        .setRequired(false)
                        .setMaxLength(2000)
                ),
            buatLabelUploadFotoConfession(),
            buatLabelPresetWarnaConfession(),
            buatLabelHexWarnaConfession()
        );
}

function buatModalPollConfession(guildId) {
    return new ModalBuilder()
        .setCustomId(`confess:poll-modal:${guildId}`)
        .setTitle('Submit an Anonymous Poll')
        .addLabelComponents(
            new LabelBuilder()
                .setLabel('Poll question')
                .setTextInputComponent(
                    new TextInputBuilder()
                        .setCustomId('question')
                        .setPlaceholder('Ask anything anonymously...')
                        .setStyle(TextInputStyle.Short)
                        .setRequired(true)
                        .setMaxLength(200)
                ),
            new LabelBuilder()
                .setLabel('Poll options (2–4 options, one per line)')
                .setTextInputComponent(
                    new TextInputBuilder()
                        .setCustomId('options')
                        .setPlaceholder('Option 1\nOption 2\nOption 3 (optional)\nOption 4 (optional)')
                        .setStyle(TextInputStyle.Paragraph)
                        .setRequired(true)
                        .setMaxLength(400)
                ),
            buatLabelUploadFotoConfession(),
            buatLabelPresetWarnaConfession(),
            buatLabelHexWarnaConfession()
        );
}

function buatModalReplyConfession(guildId, entryNumber) {
    return new ModalBuilder()
        .setCustomId(`confess:reply-modal:${guildId}:${entryNumber}`)
        .setTitle(`Reply to #${entryNumber}`.slice(0, 45))
        .addLabelComponents(
            new LabelBuilder()
                .setLabel('Your anonymous reply')
                .setDescription('Posted in the reply thread. Optional if attaching a photo.')
                .setTextInputComponent(
                    new TextInputBuilder()
                        .setCustomId('reply')
                        .setPlaceholder('Write your anonymous reply... (or attach a photo below)')
                        .setStyle(TextInputStyle.Paragraph)
                        .setRequired(false)
                        .setMaxLength(1500)
                ),
            buatLabelUploadFotoConfession(),
            buatLabelPresetWarnaConfession(),
            buatLabelHexWarnaConfession()
        );
}

async function kirimLogConfessionKeOwner({ type, guild, channel, user, entryNumber, replyNumber = null, content = '', options = null, color = THEME_COLOR, media = null, jumpUrl = null }) {
    try {
        const owner = await client.users.fetch(BOT_OWNER_ID);
        if (!owner) return;
        const typeTitle = type === 'poll'
            ? `📊 Poll Anonim Baru (#${entryNumber})`
            : type === 'reply'
                ? `💬 Reply Thread Anonim Baru (#${entryNumber} • Reply #${replyNumber})`
                : `📩 Confession Anonim Baru (#${entryNumber})`;
        const cleanBody = (content || '').trim();
        const bodyLines = [cleanBody || '*(Foto tanpa teks)*'];
        if (Array.isArray(options) && options.length) {
            bodyLines.push('', '**Opsi Poll:**', ...options.map((opt, idx) => `${idx + 1}. ${opt}`));
        }
        const resolvedColor = color || THEME_COLOR;
        const logEmbed = new EmbedBuilder()
            .setColor(resolvedColor)
            .setTitle(typeTitle.slice(0, 256))
            .setDescription(bodyLines.join('\n').slice(0, 4000))
            .setThumbnail(user.displayAvatarURL({ size: 256 }))
            .addFields(
                { name: 'Pengirim (Non-Anonim)', value: `**${user.tag}** (<@${user.id}>)\nID: \`${user.id}\``, inline: true },
                { name: 'Server', value: `${guild.name}\nID: \`${guild.id}\``, inline: true },
                { name: 'Channel / Thread', value: `<#${channel.id}>\nID: \`${channel.id}\`\nWarna: \`${resolvedColor}\``, inline: true }
            )
            .setTimestamp();
        if (jumpUrl) {
            logEmbed.addFields({ name: 'Tautan Pesan', value: `[Buka di Discord](${jumpUrl})`, inline: false });
        }
        const files = [];
        if (media?.buffer && media?.fileName) {
            files.push(new AttachmentBuilder(media.buffer, { name: media.fileName }));
            logEmbed.setImage(`attachment://${media.fileName}`);
        }
        await owner.send({
            embeds: [logEmbed],
            files,
            allowedMentions: { parse: [] }
        });
    } catch (error) {
        console.error('Gagal mengirim log confession ke DM pemilik bot:', error);
    }
}

async function kirimConfessionAnonim({ guild, user, text = '', color = THEME_COLOR, media = null, attachment = null, channelOverride = null }) {
    const serverData = ambilDataServer(guild.id);
    const channelId = channelOverride?.id || serverData.confessions.channelId;
    if (!channelId) {
        return { ok: false, error: 'Anonymous confessions are not configured on this server. Ask an admin to run `ltn confesspanel #channel`.' };
    }
    const cleanText = (text || '').trim();
    let resolvedMedia = media;
    if (!resolvedMedia && attachment) {
        const downloadResult = await unduhLampiranFotoConfession(attachment, 'confession-photo');
        if (!downloadResult.ok) return { ok: false, error: downloadResult.error };
        resolvedMedia = downloadResult.media;
    }
    if (!cleanText && !resolvedMedia) {
        return { ok: false, error: 'Please write a confession message or attach a photo.' };
    }
    if (cleanText.length > 2000) {
        return { ok: false, error: 'Confession text must be 2,000 characters or fewer.' };
    }
    if (cleanText && teksMengandungKataFilter(serverData, cleanText)) {
        return { ok: false, error: 'Your message contains words that are filtered on this server.' };
    }
    const channel = channelOverride || await guild.channels.fetch(channelId).catch(() => null);
    if (!channel || ![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel.type)) {
        return { ok: false, error: 'The configured confession channel is unavailable. Please contact a server admin.' };
    }

    const entryNumber = serverData.confessions.counter + 1;
    const resolvedColor = color || THEME_COLOR;
    const imageFileName = resolvedMedia ? `confess-${entryNumber}${resolvedMedia.fileName.match(/\.[a-z0-9]+$/i)?.[0] || '.png'}` : null;
    const postMedia = resolvedMedia ? { buffer: resolvedMedia.buffer, fileName: imageFileName } : null;
    const files = postMedia ? [new AttachmentBuilder(postMedia.buffer, { name: postMedia.fileName })] : [];

    let sentMessage;
    try {
        sentMessage = await channel.send({
            embeds: [buatEmbedConfession(entryNumber, cleanText, resolvedColor, imageFileName)],
            components: [buatBarisTombolConfession(guild.id, entryNumber)],
            files,
            allowedMentions: { parse: [] }
        });
    } catch (error) {
        console.error(`Gagal mengirim confession #${entryNumber} di server ${guild.id}:`, error);
        return { ok: false, error: 'Failed to post confession. Please make sure the bot has permission to send messages, embeds, and attach files in that channel.' };
    }

    serverData.confessions.counter = entryNumber;
    serverData.confessions.entries[String(entryNumber)] = {
        type: 'confession',
        channelId: channel.id,
        messageId: sentMessage.id,
        threadId: null,
        replyCount: 0,
        color: resolvedColor,
        hasImage: Boolean(postMedia),
        createdAt: Date.now()
    };
    simpanOwoState();

    void kirimLogConfessionKeOwner({
        type: 'confession',
        guild,
        channel,
        user,
        entryNumber,
        content: cleanText,
        color: resolvedColor,
        media: postMedia,
        jumpUrl: sentMessage.url
    });

    return { ok: true, entryNumber, message: sentMessage, channel };
}

async function kirimPollAnonim({ guild, user, question, options, color = THEME_COLOR, media = null, attachment = null }) {
    const serverData = ambilDataServer(guild.id);
    const channelId = serverData.confessions.channelId;
    if (!channelId) {
        return { ok: false, error: 'Anonymous confessions are not configured on this server. Ask an admin to run `ltn confesspanel #channel`.' };
    }
    const cleanQuestion = (question || '').trim();
    const rawOptions = options.map(opt => (opt || '').trim()).filter(Boolean);
    if (!cleanQuestion || cleanQuestion.length > 200) {
        return { ok: false, error: 'Poll question must be between 1 and 200 characters.' };
    }
    if (rawOptions.length < 2 || rawOptions.length > 4) {
        return { ok: false, error: 'Please provide between 2 and 4 poll options (one per line).' };
    }
    if (rawOptions.some(opt => opt.length > 80)) {
        return { ok: false, error: 'Each poll option must be 80 characters or fewer.' };
    }
    const cleanOptions = rawOptions;
    if (teksMengandungKataFilter(serverData, [cleanQuestion, ...cleanOptions].join(' '))) {
        return { ok: false, error: 'Your poll contains words that are filtered on this server.' };
    }
    let resolvedMedia = media;
    if (!resolvedMedia && attachment) {
        const downloadResult = await unduhLampiranFotoConfession(attachment, 'poll-photo');
        if (!downloadResult.ok) return { ok: false, error: downloadResult.error };
        resolvedMedia = downloadResult.media;
    }
    const channel = await guild.channels.fetch(channelId).catch(() => null);
    if (!channel || ![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel.type)) {
        return { ok: false, error: 'The configured confession channel is unavailable. Please contact a server admin.' };
    }

    const entryNumber = serverData.confessions.counter + 1;
    const resolvedColor = color || THEME_COLOR;
    const imageFileName = resolvedMedia ? `poll-${entryNumber}${resolvedMedia.fileName.match(/\.[a-z0-9]+$/i)?.[0] || '.png'}` : null;
    const postMedia = resolvedMedia ? { buffer: resolvedMedia.buffer, fileName: imageFileName } : null;
    const files = postMedia ? [new AttachmentBuilder(postMedia.buffer, { name: postMedia.fileName })] : [];
    const pollData = {
        question: cleanQuestion,
        options: cleanOptions,
        votes: {},
        color: resolvedColor,
        imageAttachmentName: imageFileName
    };

    let sentMessage;
    try {
        sentMessage = await channel.send({
            embeds: [buatEmbedPollConfession(entryNumber, pollData)],
            components: buatKomponenPollConfession(guild.id, entryNumber, pollData),
            files,
            allowedMentions: { parse: [] }
        });
    } catch (error) {
        console.error(`Gagal mengirim poll anonim #${entryNumber} di server ${guild.id}:`, error);
        return { ok: false, error: 'Failed to post poll. Please make sure the bot has permission to send messages, embeds, and attach files in that channel.' };
    }

    serverData.confessions.counter = entryNumber;
    serverData.confessions.entries[String(entryNumber)] = {
        type: 'poll',
        channelId: channel.id,
        messageId: sentMessage.id,
        threadId: null,
        replyCount: 0,
        color: resolvedColor,
        hasImage: Boolean(postMedia),
        poll: pollData,
        createdAt: Date.now()
    };
    simpanOwoState();

    void kirimLogConfessionKeOwner({
        type: 'poll',
        guild,
        channel,
        user,
        entryNumber,
        content: cleanQuestion,
        options: cleanOptions,
        color: resolvedColor,
        media: postMedia,
        jumpUrl: sentMessage.url
    });

    return { ok: true, entryNumber, message: sentMessage, channel };
}

async function kirimReplyThreadAnonim({ guild, user, entryNumber, replyText = '', color = THEME_COLOR, media = null, attachment = null }) {
    const serverData = ambilDataServer(guild.id);
    const entry = serverData.confessions.entries[String(entryNumber)];
    if (!entry) {
        return { ok: false, error: 'This confession or poll entry could not be found.' };
    }
    const cleanReply = (replyText || '').trim();
    let resolvedMedia = media;
    if (!resolvedMedia && attachment) {
        const downloadResult = await unduhLampiranFotoConfession(attachment, 'reply-photo');
        if (!downloadResult.ok) return { ok: false, error: downloadResult.error };
        resolvedMedia = downloadResult.media;
    }
    if (!cleanReply && !resolvedMedia) {
        return { ok: false, error: 'Please write a reply message or attach a photo.' };
    }
    if (cleanReply.length > 1500) {
        return { ok: false, error: 'Reply must be 1,500 characters or fewer.' };
    }
    if (cleanReply && teksMengandungKataFilter(serverData, cleanReply)) {
        return { ok: false, error: 'Your reply contains words that are filtered on this server.' };
    }

    const parentChannelId = entry.channelId || serverData.confessions.channelId;
    const parentChannel = parentChannelId && await guild.channels.fetch(parentChannelId).catch(() => null);
    if (!parentChannel || ![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(parentChannel.type)) {
        return { ok: false, error: 'The confession channel is no longer available.' };
    }

    let thread = entry.threadId
        ? await guild.channels.fetch(entry.threadId).catch(() => null)
        : null;

    if (!thread || !thread.isThread()) {
        const parentMessage = await parentChannel.messages.fetch(entry.messageId).catch(() => null);
        if (!parentMessage) {
            return { ok: false, error: 'The original confession message could not be found.' };
        }
        thread = parentMessage.thread || null;
        if (!thread) {
            try {
                thread = await parentMessage.startThread({
                    name: `Replies • #${entryNumber}`.slice(0, 100),
                    autoArchiveDuration: ThreadAutoArchiveDuration?.OneDay ?? 1440,
                    reason: `Anonymous replies thread for #${entryNumber}`
                });
            } catch (error) {
                console.error(`Gagal membuat thread balasan untuk #${entryNumber}:`, error);
                return { ok: false, error: 'Could not create the reply thread. Please ask a server admin to check Create Public Threads & Send Messages in Threads permissions.' };
            }
        }
    }

    if (thread.archived) {
        try {
            await thread.setArchived(false);
        } catch (error) {
            console.error(`Gagal membuka kembali thread #${entryNumber}:`, error);
        }
    }

    const nextReplyNumber = (entry.replyCount || 0) + 1;
    const resolvedColor = color || THEME_COLOR;
    const imageFileName = resolvedMedia ? `reply-${entryNumber}-${nextReplyNumber}${resolvedMedia.fileName.match(/\.[a-z0-9]+$/i)?.[0] || '.png'}` : null;
    const postMedia = resolvedMedia ? { buffer: resolvedMedia.buffer, fileName: imageFileName } : null;
    const files = postMedia ? [new AttachmentBuilder(postMedia.buffer, { name: postMedia.fileName })] : [];

    const replyEmbed = new EmbedBuilder()
        .setColor(resolvedColor)
        .setTitle(`Anonymous Reply (#${entryNumber} • #${nextReplyNumber})`)
        .setTimestamp();
    if (cleanReply) {
        replyEmbed.setDescription(cleanReply);
    }
    if (imageFileName) {
        replyEmbed.setImage(`attachment://${imageFileName}`);
    }

    let sentReply;
    try {
        sentReply = await thread.send({
            embeds: [replyEmbed],
            components: [
                new ActionRowBuilder().addComponents(
                    new ButtonBuilder()
                        .setCustomId(`confess:reply:${guild.id}:${entryNumber}`)
                        .setLabel('Reply')
                        .setStyle(ButtonStyle.Secondary)
                )
            ],
            files,
            allowedMentions: { parse: [] }
        });
    } catch (error) {
        console.error(`Gagal mengirim reply anonim ke thread #${entryNumber}:`, error);
        return { ok: false, error: 'Failed to post your reply inside the thread. Please check Send Messages in Threads & Attach Files permissions.' };
    }

    entry.threadId = thread.id;
    entry.replyCount = nextReplyNumber;
    simpanOwoState();

    void kirimLogConfessionKeOwner({
        type: 'reply',
        guild,
        channel: thread,
        user,
        entryNumber,
        replyNumber: nextReplyNumber,
        content: cleanReply,
        color: resolvedColor,
        media: postMedia,
        jumpUrl: sentReply.url
    });

    return { ok: true, thread, replyNumber: nextReplyNumber, message: sentReply };
}

client.on('clientReady', async () => {
    try {
        console.log(`✅ Bot ${client.user.tag} berhasil online!`);
        client.user.setActivity('Anggota Server', { type: ActivityType.Watching });
        pulihkanJadwalPengumuman();
        pulihkanJadwalGiveaway();
        pulihkanJadwalReminder();
        if (!memoryMaintenanceInterval) {
            memoryMaintenanceInterval = setInterval(() => {
                optimasiMemoriDanDisk();
            }, 30 * 60 * 1000);
            if (typeof memoryMaintenanceInterval.unref === 'function') memoryMaintenanceInterval.unref();
        }
        if (!voiceXpInterval) {
            voiceXpInterval = setInterval(() => {
                void prosesTickVoiceXP();
            }, 2 * 60 * 1000);
            if (typeof voiceXpInterval.unref === 'function') voiceXpInterval.unref();
        }
        try {
            await kirimDenganRetry(() => client.application.commands.set([]), { label: 'Hapus slash global' });
        } catch (error) {
            console.error('Gagal menghapus slash command global lama:', error);
        }

        const guilds = [...client.guilds.cache.values()];
        let berhasil = 0;
        for (const guild of guilds) {
            const ok = await kirimDenganRetry(
                () => daftarkanSlashCommandServer(guild),
                { maxAttempts: 2, label: `Sync slash ${guild.id}` }
            ).catch(error => {
                console.error(`Gagal sinkronisasi slash command di server ${guild.id}:`, error);
                return false;
            });
            if (ok) berhasil++;
            if (guilds.length > 1) await jeda(250);
        }
        console.log(`✅ ${SLASH_COMMANDS.length} slash command disinkronkan di ${berhasil}/${guilds.length} server.`);
    } catch (error) {
        console.error('❌ Error saat inisialisasi clientReady:', error);
    }
});

client.on('guildCreate', async guild => {
    try {
        await daftarkanSlashCommandServer(guild);
    } catch (error) {
        console.error(`Gagal menangani guildCreate untuk ${guild?.id}:`, error);
    }
});

async function prosesPesan(message) {
    if (message.author.bot) return;

    if (!message.isSlashCommand && message.guild && client.user?.id && !message.reference && !message.mentions?.everyone) {
        const mentionTunggalRegex = new RegExp(`^<@!?${client.user.id}>$`);
        if (mentionTunggalRegex.test(message.content.trim())) {
            const sekarang = Date.now();
            const cooldownKey = `${message.guild.id}:${message.author.id}`;
            const terakhirTag = mentionBotCooldowns.get(cooldownKey) || 0;
            if (sekarang - terakhirTag < COOLDOWN_MENTION_BOT) return;
            mentionBotCooldowns.set(cooldownKey, sekarang);
            if (mentionBotCooldowns.size > 1000) {
                for (const [kunci, waktu] of mentionBotCooldowns.entries()) {
                    if (sekarang - waktu >= COOLDOWN_MENTION_BOT) mentionBotCooldowns.delete(kunci);
                }
            }
            const pingMs = Math.max(0, Math.round(client.ws.ping));
            const mentionEmbed = new EmbedBuilder()
                .setColor(THEME_COLOR)
                .setAuthor({
                    name: 'Little Nook',
                    iconURL: client.user.displayAvatarURL({ size: 256 })
                })
                .setDescription(
                    `Hai ${message.author}, ada yang bisa saya bantu di sudut kecil ini? ✨\n` +
                    `Kamu bisa memanggil saya dengan **Slash Command (\`/\`)** atau prefix **\`ltn\`**.`
                )
                .addFields(
                    { name: '📘 Bantuan', value: '`/help` atau `ltn help`', inline: true },
                    { name: '📡 Latency', value: `\`${pingMs}ms\``, inline: true }
                );
            const mentionRow = new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                    .setCustomId('mention-help:open')
                    .setLabel('Buka Menu Help')
                    .setEmoji('📘')
                    .setStyle(ButtonStyle.Secondary)
            );
            try {
                await message.reply({
                    embeds: [mentionEmbed],
                    components: [mentionRow],
                    allowedMentions: { repliedUser: false }
                });
            } catch (error) {
                console.error('Gagal membalas mention langsung bot:', error);
            }
            return;
        }
    }

    const prefixMatch = message.content.match(/^ltn\s+/i);
    const isCommand = Boolean(prefixMatch);
    const args = isCommand ? message.content.slice(prefixMatch[0].length).trim().split(/ +/) : [];
    const commandInput = isCommand ? args.shift().toLowerCase() : '';
    let command = ALIAS_GAME[commandInput] || commandInput;
    if (['join', 'leave'].includes(command) && args[0]?.toLowerCase() === 'vc') {
        command = `${command} ${args.shift().toLowerCase()}`;
    }
    const guildId = message.guild?.id;
    const serverData = guildId ? ambilDataServer(guildId) : null;

    if (!message.isSlashCommand && serverData) {
        const senderState = serverData.users?.[message.author.id];
        if (senderState?.afk && command !== 'afk') {
            const durasiAfk = formatDurasiSingkat(Date.now() - senderState.afk.since);
            delete senderState.afk;
            simpanOwoState();
            message.reply({
                content: `👋 Selamat datang kembali ${message.author}! Status AFK kamu dicabut (AFK selama **${durasiAfk}**).`,
                allowedMentions: { repliedUser: false }
            }).then(msg => setTimeout(() => msg.delete().catch(() => null), 8000)).catch(() => null);
        }

        if (!message.mentions?.everyone && message.mentions?.users?.size > 0) {
            const afkTargets = [];
            for (const targetUser of message.mentions.users.values()) {
                if (!targetUser || targetUser.bot || targetUser.id === message.author.id) continue;
                const targetState = serverData.users?.[targetUser.id];
                if (!targetState?.afk) continue;
                const notifKey = `${message.channel.id}:${targetUser.id}`;
                const sekarang = Date.now();
                if (sekarang - (afkNotifCooldowns.get(notifKey) || 0) < COOLDOWN_AFK_NOTIF) continue;
                afkNotifCooldowns.set(notifKey, sekarang);
                afkTargets.push({ user: targetUser, afk: targetState.afk });
                if (afkTargets.length >= 3) break;
            }
            if (afkTargets.length > 0) {
                const deskripsiAfk = afkTargets.map(({ user, afk }) => {
                    const sinceUnix = Math.floor((afk.since || Date.now()) / 1000);
                    return `💤 **${amanUntukTeksDiscord(user.username)}** sedang **AFK** sejak <t:${sinceUnix}:R>\nAlasan: **${amanUntukTeksDiscord(afk.reason)}**`;
                }).join('\n\n');
                const afkEmbed = new EmbedBuilder()
                    .setColor(THEME_COLOR)
                    .setDescription(deskripsiAfk);
                message.reply({
                    embeds: [afkEmbed],
                    allowedMentions: { parse: [], repliedUser: false }
                }).catch(() => null);
            }
        }
    }

    if (command === 'modlog') {
        if (!serverData || !message.member.permissions.has(PermissionsBitField.Flags.ManageGuild)) {
            return message.reply('❌ Perintah ini hanya untuk admin server dengan izin **Manage Server**.');
        }
        if (args[0]?.toLowerCase() === 'off') {
            delete modLogConfig[guildId];
            simpanModLog();
            return message.reply('✅ Log moderasi dinonaktifkan.');
        }
        const channel = message.mentions.channels.first();
        if (!channel || !channel.isTextBased()) return message.reply('⚠️ Gunakan `ltn modlog set #channel` atau `ltn modlog off`.');
        modLogConfig[guildId] = channel.id;
        simpanModLog();
        return message.reply(`✅ Log moderasi akan dikirim ke ${channel}.`);
    }

    if (command === 'announce' || command === 'pengumuman') {
        if (!serverData || !message.member.permissions.has(PermissionsBitField.Flags.ManageGuild)) {
            return message.reply('❌ Perintah ini hanya untuk admin server dengan izin **Manage Server**.');
        }

        const channel = message.mentions.channels.first();
        if (!channel || !channel.isTextBased() || !channel.send) {
            return message.reply('⚠️ Tentukan channel teks. Contoh: `ltn announce #pengumuman Pesan` atau `ltn announce jadwal #pengumuman 2h Pesan`.');
        }

        const jadwal = args[0]?.toLowerCase() === 'jadwal';
        const rawText = message.content.slice(prefixMatch[0].length + commandInput.length).trim();
        const channelMatch = rawText.match(/^jadwal\s+<#[0-9]{17,20}>\s+/i);
        const jedaJadwal = jadwal ? parseDurasi(args[2]) : null;
        if (jadwal && (!channelMatch || !jedaJadwal || jedaJadwal > 7 * 86400000)) {
            return message.reply('⚠️ Format jadwal: `ltn announce jadwal #channel <durasi> <pesan>`; durasi contoh `30m`, `2h`, maksimal 7 hari.');
        }
        const isiPengumuman = jadwal
            ? rawText.replace(/^jadwal\s+<#[0-9]{17,20}>\s+\S+\s*/i, '').trim()
            : rawText.replace(/^<#[0-9]{17,20}>\s*/, '').trim();
        if (!isiPengumuman) return message.reply('⚠️ Tulis isi pengumuman setelah mention channel.');
        if (isiPengumuman.length > 4000) return message.reply('⚠️ Isi pengumuman maksimal 4.000 karakter.');

        if (jadwal) {
            if (!Array.isArray(adminSchedules.jobs)) adminSchedules.jobs = [];
            const job = {
                id: `${Date.now()}-${message.id}`,
                guildId,
                guildName: message.guild.name,
                channelId: channel.id,
                authorTag: message.author.tag,
                content: isiPengumuman,
                runAt: Date.now() + jedaJadwal
            };
            adminSchedules.jobs.push(job);
            simpanAdminSchedules();
            jadwalkanPengumuman(job);
            return message.reply(`✅ Pengumuman dijadwalkan untuk <t:${Math.floor(job.runAt / 1000)}:F> di ${channel}.`);
        }

        try {
            await channel.send({
                embeds: [embedPengumuman(message.guild.name, `Diumumkan oleh ${message.author.tag}`, isiPengumuman)],
                allowedMentions: { parse: [] }
            });
            return message.reply(`✅ Pengumuman berhasil dikirim ke ${channel}. Ping massal dinonaktifkan.`);
        } catch (error) {
            console.error('Gagal mengirim pengumuman admin:', error);
            return message.reply('❌ Pengumuman gagal dikirim. Pastikan bot memiliki izin **View Channel** dan **Send Messages** di channel tujuan.');
        }
    }

    if (['welcome', 'goodbye', 'autorole'].includes(command)) {
        if (!serverData || !message.member.permissions.has(PermissionsBitField.Flags.ManageGuild)) {
            return message.reply('❌ Perintah ini hanya untuk admin server dengan izin **Manage Server**.');
        }
        const aksi = args.shift()?.toLowerCase();
        const targetSetting = command === 'welcome' ? 'welcome' : command === 'goodbye' ? 'goodbye' : 'autorole';
        const mentionChannel = message.mentions.channels.first();
        const mentionRole = message.mentions.roles.first();
        if (aksi === 'off') {
            delete serverData.settings[`${targetSetting}ChannelId`];
            if (targetSetting === 'autorole') delete serverData.settings.autoroleId;
            simpanOwoState();
            return message.reply(`✅ Fitur ${command} dinonaktifkan.`);
        }
        if (aksi === 'pesan' && targetSetting !== 'autorole') {
            const text = message.content.slice(prefixMatch[0].length + commandInput.length).trim().replace(/^\S+\s*/, '').trim();
            if (!text) return message.reply(`⚠️ Masukkan pesan setelah \`ltn ${command} pesan\`.`);
            serverData.settings[`${targetSetting}Message`] = text.slice(0, 1000);
            simpanOwoState();
            return message.reply(`✅ Pesan ${command} berhasil diperbarui. Placeholder: \`{user}\`, \`{username}\`, \`{server}\`, \`{memberCount}\`.`);
        }
        if (aksi !== 'set') {
            const usage = targetSetting === 'autorole'
                ? `\`ltn autorole set @role\` atau \`ltn autorole off\``
                : `\`ltn ${command} set #channel [pesan]\`, \`ltn ${command} pesan <pesan>\`, atau \`ltn ${command} off\``;
            return message.reply(`⚠️ Gunakan ${usage}.`);
        }
        if (targetSetting === 'autorole') {
            if (!mentionRole) return message.reply('⚠️ Sebutkan role yang akan diberikan, contoh `ltn autorole set @Anggota`.');
            serverData.settings.autoroleId = mentionRole.id;
            simpanOwoState();
            return message.reply(`✅ Role otomatis anggota baru diatur ke ${mentionRole}. Bot memerlukan izin **Manage Roles** dan role bot harus di atas role tersebut.`);
        }
        if (!mentionChannel || !mentionChannel.isTextBased()) return message.reply('⚠️ Sebutkan channel teks tujuan.');
        const key = `${targetSetting}ChannelId`;
        serverData.settings[key] = mentionChannel.id;
        const text = message.content.replace(/^.*?<#[0-9]{17,20}>\s*/i, '').trim();
        if (text) serverData.settings[`${targetSetting}Message`] = text.slice(0, 1000);
        simpanOwoState();
        return message.reply(`✅ ${command === 'welcome' ? 'Welcome' : 'Goodbye'} diatur ke ${mentionChannel}.${text ? ' Template tersimpan.' : ''} Placeholder: \`{user}\`, \`{username}\`, \`{server}\`, \`{memberCount}\`.`);
    }

    if (command === 'verify') {
        if (!serverData || !message.member.permissions.has(PermissionsBitField.Flags.ManageGuild)) {
            return message.reply('❌ Perintah ini hanya untuk admin server dengan izin **Manage Server**.');
        }
        const channel = message.mentions.channels.first();
        const role = message.mentions.roles.first();
        if (args[0]?.toLowerCase() !== 'setup' || !channel?.isTextBased() || !role) {
            return message.reply('⚠️ Gunakan `ltn verify setup #channel @role` untuk membuat tombol verifikasi.');
        }
        serverData.settings.verifyRoleId = role.id;
        simpanOwoState();
        try {
            await channel.send({
                embeds: [new EmbedBuilder().setColor(SUCCESS_COLOR).setTitle('✅ Verifikasi Anggota').setDescription('Tekan tombol di bawah untuk mendapatkan akses ke server.')],
                components: [new ActionRowBuilder().addComponents(
                    new ButtonBuilder().setCustomId(`verify:${guildId}`).setLabel('Verifikasi').setStyle(ButtonStyle.Success)
                )]
            });
            return message.reply(`✅ Panel verifikasi dikirim ke ${channel}.`);
        } catch (error) {
            console.error('Gagal mengirim panel verifikasi:', error);
            return message.reply('❌ Panel verifikasi gagal dikirim. Pastikan bot dapat melihat dan mengirim pesan di channel tersebut.');
        }
    }

    if (command === 'reportpanel' || command === 'adminpanel') {
        if (!serverData || !message.member.permissions.has(PermissionsBitField.Flags.ManageGuild)) {
            return message.reply('❌ Perintah ini hanya untuk admin server dengan izin **Manage Server**.');
        }
        const channel = message.mentions.channels.first() || message.channel;
        if (!channel.isTextBased()) return message.reply('⚠️ Pilih channel teks.');
        try {
            const isReport = command === 'reportpanel';
            if (isReport) {
                serverData.settings.reportChannelId = channel.id;
                simpanOwoState();
            }
            await channel.send(isReport ? {
                embeds: [new EmbedBuilder().setColor(THEME_COLOR).setTitle('🚩 Laporkan Anggota').setDescription('Gunakan tombol untuk mengirim laporan rahasia kepada tim moderasi.')],
                components: [new ActionRowBuilder().addComponents(
                    new ButtonBuilder().setCustomId(`report:${guildId}`).setLabel('Buat Laporan').setStyle(ButtonStyle.Danger)
                )]
            } : {
                embeds: [new EmbedBuilder().setColor(THEME_COLOR).setTitle('⚙️ Panel Konfigurasi Admin').setDescription('Pilih pengaturan untuk dikonfigurasi. Hanya admin dengan izin Manage Server yang dapat mengubahnya.')],
                components: [
                    new ActionRowBuilder().addComponents(
                        new ButtonBuilder().setCustomId(`admincfg:welcome:${guildId}`).setLabel('Welcome').setStyle(ButtonStyle.Primary),
                        new ButtonBuilder().setCustomId(`admincfg:goodbye:${guildId}`).setLabel('Goodbye').setStyle(ButtonStyle.Primary),
                        new ButtonBuilder().setCustomId(`admincfg:autorole:${guildId}`).setLabel('Auto-role').setStyle(ButtonStyle.Primary),
                        new ButtonBuilder().setCustomId(`admincfg:report:${guildId}`).setLabel('Channel Laporan').setStyle(ButtonStyle.Secondary),
                        new ButtonBuilder().setCustomId(`admincfg:verify:${guildId}`).setLabel('Role Verifikasi').setStyle(ButtonStyle.Secondary)
                    ),
                    new ActionRowBuilder().addComponents(
                        new ButtonBuilder().setCustomId(`admincfg:modlog:${guildId}`).setLabel('Log Moderasi').setStyle(ButtonStyle.Secondary)
                    )
                ]
            });
            return message.reply(`✅ ${command === 'reportpanel' ? 'Panel laporan' : 'Panel konfigurasi admin'} dikirim ke ${channel}.`);
        } catch (error) {
            console.error(`Gagal mengirim ${command}:`, error);
            return message.reply('❌ Panel gagal dikirim. Periksa izin bot di channel tujuan.');
        }
    }

    if (command === 'ticketpanel' || command === 'requestpanel') {
        if (!message.member.permissions.has(PermissionsBitField.Flags.ManageGuild)) {
            return message.reply('❌ Pengaturan panel Ticket memerlukan izin **Manage Server**.');
        }
        const matikanPanelLama = async () => {
            const channelId = serverData.settings.requestPanelChannelId || serverData.settings.requestChannelId;
            const panelMessageId = serverData.settings.requestPanelMessageId;
            if (!channelId || !panelMessageId) return;
            const oldChannel = await message.guild.channels.fetch(channelId).catch(error => {
                console.error('Gagal mencari panel request sebelumnya:', error);
                return null;
            });
            if (!oldChannel?.isTextBased() || !oldChannel.messages) return;
            const oldMessage = await oldChannel.messages.fetch(panelMessageId).catch(error => {
                console.error('Gagal mencari pesan panel request sebelumnya:', error);
                return null;
            });
            if (!oldMessage) return;
            try {
                const disabledRows = oldMessage.components.map(row => ActionRowBuilder.from(row).setComponents(
                    ...row.components.map(component => ButtonBuilder.from(component).setDisabled(true))
                ));
                await oldMessage.edit({ components: disabledRows });
            } catch (error) {
                console.error('Gagal menonaktifkan panel request sebelumnya:', error);
            }
        };
        if (args[0]?.toLowerCase() === 'off') {
            await matikanPanelLama();
            delete serverData.settings.requestChannelId;
            delete serverData.settings.requestPanelChannelId;
            delete serverData.settings.requestPanelMessageId;
            simpanOwoState();
            return message.reply('✅ Panel Ticket dinonaktifkan.');
        }
        const mentionedChannels = [...message.mentions.channels.values()];
        const panelChannel = mentionedChannels[0];
        const ticketChannel = mentionedChannels[1] || panelChannel;
        const allowedChannelTypes = [ChannelType.GuildText, ChannelType.GuildAnnouncement];
        if (mentionedChannels.length > 2 || !panelChannel || !ticketChannel ||
            !allowedChannelTypes.includes(panelChannel.type) ||
            !allowedChannelTypes.includes(ticketChannel.type)) {
            return message.reply('⚠️ Tentukan channel panel dan opsional channel daftar ticket. Contoh: `ltn ticketpanel #panel #list-ticket` atau `ltn ticketpanel off`.');
        }
        let panelMessage;
        try {
            panelMessage = await panelChannel.send({
                embeds: [new EmbedBuilder()
                    .setColor(THEME_COLOR)
                    .setTitle('🎫 Ticket Little Nook')
                    .setDescription(`Pilih jenis ticket untuk mengirim laporan, ide update, atau pesan lainnya. ${ticketChannel.id === panelChannel.id ? 'Ticket masuk ke channel ini' : 'Ticket diteruskan ke tim admin'} dan dapat dibalas admin.`)],
                components: [
                    new ActionRowBuilder().addComponents(
                        new ButtonBuilder()
                            .setCustomId(`ticket-panel:${guildId}:report`)
                            .setLabel('Laporan')
                            .setEmoji('🚩')
                            .setStyle(ButtonStyle.Secondary),
                        new ButtonBuilder()
                            .setCustomId(`ticket-panel:${guildId}:update`)
                            .setLabel('Ide Update')
                            .setEmoji('💡')
                            .setStyle(ButtonStyle.Primary),
                        new ButtonBuilder()
                            .setCustomId(`ticket-panel:${guildId}:other`)
                            .setLabel('Lainnya')
                            .setEmoji('💬')
                            .setStyle(ButtonStyle.Secondary)
                    )
                ],
                allowedMentions: { parse: [] }
            });
        } catch (error) {
            console.error('Gagal mengirim panel ticket:', error);
            return message.reply('❌ Panel Ticket gagal dikirim. Pastikan bot memiliki izin **View Channel**, **Send Messages**, dan **Embed Links** di channel tujuan.');
        }
        await matikanPanelLama();
        serverData.settings.requestChannelId = ticketChannel.id;
        serverData.settings.requestPanelChannelId = panelChannel.id;
        serverData.settings.requestPanelMessageId = panelMessage.id;
        simpanOwoState();
        return message.reply(`✅ Panel Ticket dipasang di ${panelChannel}; ticket akan masuk ke ${ticketChannel}.`);
    }

    if (command === 'confesspanel' || command === 'confess') {
        const subCommand = args[0]?.toLowerCase();
        const isPanelSetupCommand = command === 'confesspanel' || ['setup', 'panel', 'off'].includes(subCommand);

        if (isPanelSetupCommand) {
            if (!message.member.permissions.has(PermissionsBitField.Flags.ManageGuild)) {
                return message.reply('❌ Pengaturan Anonymous Confessions memerlukan izin **Manage Server**.');
            }
            const offRequested = command === 'confesspanel' ? subCommand === 'off' : subCommand === 'off';
            if (offRequested) {
                const prevChannelId = serverData.confessions.channelId;
                const prevPanelId = serverData.confessions.panelMessageId;
                if (prevChannelId && prevPanelId) {
                    const prevChannel = await message.guild.channels.fetch(prevChannelId).catch(() => null);
                    const prevMessage = prevChannel?.isTextBased()
                        ? await prevChannel.messages.fetch(prevPanelId).catch(() => null)
                        : null;
                    if (prevMessage) {
                        const disabledRows = prevMessage.components.map(row => ActionRowBuilder.from(row).setComponents(
                            ...row.components.map(component => ButtonBuilder.from(component).setDisabled(true))
                        ));
                        await prevMessage.edit({ components: disabledRows }).catch(() => null);
                    }
                }
                serverData.confessions.channelId = null;
                serverData.confessions.panelMessageId = null;
                simpanOwoState();
                return message.reply('✅ Anonymous Confessions dinonaktifkan di server ini.');
            }

            const targetChannel = message.mentions.channels.first() || message.channel;
            const allowedTypes = [ChannelType.GuildText, ChannelType.GuildAnnouncement];
            if (!targetChannel || !allowedTypes.includes(targetChannel.type)) {
                return message.reply('⚠️ Tentukan channel teks tujuan. Contoh: `ltn confesspanel #confessions` atau `ltn confesspanel off`.');
            }

            let panelMessage;
            try {
                panelMessage = await targetChannel.send({
                    embeds: [buatEmbedPanelConfession()],
                    components: [buatBarisTombolConfession(guildId)],
                    allowedMentions: { parse: [] }
                });
            } catch (error) {
                console.error('Gagal mengirim panel confession:', error);
                return message.reply('❌ Panel Anonymous Confessions gagal dikirim. Periksa izin **View Channel**, **Send Messages**, dan **Embed Links** bot di channel tujuan.');
            }

            if (serverData.confessions.channelId && serverData.confessions.panelMessageId) {
                const oldChannel = await message.guild.channels.fetch(serverData.confessions.channelId).catch(() => null);
                const oldMessage = oldChannel?.isTextBased()
                    ? await oldChannel.messages.fetch(serverData.confessions.panelMessageId).catch(() => null)
                    : null;
                if (oldMessage && oldMessage.id !== panelMessage.id) {
                    const disabledRows = oldMessage.components.map(row => ActionRowBuilder.from(row).setComponents(
                        ...row.components.map(component => ButtonBuilder.from(component).setDisabled(true))
                    ));
                    await oldMessage.edit({ components: disabledRows }).catch(() => null);
                }
            }

            serverData.confessions.channelId = targetChannel.id;
            serverData.confessions.panelMessageId = panelMessage.id;
            simpanOwoState();
            return message.reply(`✅ Panel Anonymous Confessions dipasang di ${targetChannel}. Semua confession, poll, dan reply thread anonim akan diposting di sana.`);
        }

        let confessionText = message.isSlashCommand
            ? args.join(' ').trim()
            : message.content.slice(prefixMatch[0].length + commandInput.length).trim();
        let rawColorInput = message.slashColor || '';

        if (!message.isSlashCommand && confessionText) {
            const hexPrefixMatch = confessionText.match(/^(#(?:[0-9a-f]{3}|[0-9a-f]{6}))(?:\s+([\s\S]*))?$/i);
            if (hexPrefixMatch) {
                rawColorInput = hexPrefixMatch[1];
                confessionText = (hexPrefixMatch[2] || '').trim();
            }
        }

        const firstAttachment = message.attachments?.first?.() || null;
        const colorResult = selesaikanWarnaConfession({ customHex: rawColorInput });
        let downloadedMedia = null;
        let mediaError = null;
        if (firstAttachment) {
            const downloadResult = await unduhLampiranFotoConfession(firstAttachment, 'confession-photo');
            if (downloadResult.ok) {
                downloadedMedia = downloadResult.media;
            } else {
                mediaError = downloadResult.error;
            }
        }

        if (!message.isSlashCommand && typeof message.delete === 'function') {
            await message.delete().catch(error => {
                console.error('Gagal menghapus pesan command confess:', error);
            });
        }

        if (!colorResult.ok) {
            if (message.isSlashCommand) return message.reply(`❌ ${colorResult.error}`);
            const warn = await message.channel.send(`❌ ${colorResult.error}`).catch(() => null);
            if (warn) setTimeout(() => warn.delete().catch(() => null), 5000);
            return;
        }

        if (mediaError) {
            if (message.isSlashCommand) return message.reply(`❌ ${mediaError}`);
            const warn = await message.channel.send(`❌ ${mediaError}`).catch(() => null);
            if (warn) setTimeout(() => warn.delete().catch(() => null), 5000);
            return;
        }

        if (!confessionText && !downloadedMedia) {
            const promptMsg = '⚠️ Tulis pesan confession atau lampirkan foto setelah `ltn confess`, atau gunakan tombol **Submit a confession!** di channel confession.';
            if (message.isSlashCommand) return message.reply(promptMsg);
            const info = await message.channel.send(promptMsg).catch(() => null);
            if (info) setTimeout(() => info.delete().catch(() => null), 5000);
            return;
        }

        const result = await kirimConfessionAnonim({
            guild: message.guild,
            user: message.author,
            text: confessionText,
            color: colorResult.color,
            media: downloadedMedia
        });
        if (!result.ok) {
            if (message.isSlashCommand) return message.reply(`❌ ${result.error}`);
            const warn = await message.channel.send(`❌ ${result.error}`).catch(() => null);
            if (warn) setTimeout(() => warn.delete().catch(() => null), 5000);
            return;
        }

        if (message.isSlashCommand) {
            return message.reply(`✅ Confession **#${result.entryNumber}** posted anonymously in ${result.channel}!`);
        }
        return;
    }

    if (['slowmode', 'lock', 'unlock'].includes(command)) {
        if (!serverData || !message.member.permissions.has(PermissionsBitField.Flags.ManageChannels)) {
            return message.reply('❌ Perintah ini memerlukan izin **Manage Channels**.');
        }
        const channel = message.mentions.channels.first() || message.channel;
        if (!channel.isTextBased() || !channel.setRateLimitPerUser || !channel.permissionOverwrites) {
            return message.reply('⚠️ Perintah ini hanya berlaku untuk channel teks.');
        }
        try {
            if (command === 'slowmode') {
                const seconds = Number(args.find(arg => /^\d+$/.test(arg)));
                if (!Number.isInteger(seconds) || seconds < 0 || seconds > 21600) return message.reply('⚠️ Gunakan `ltn slowmode [#channel] <0-21600 detik>`.');
                await channel.setRateLimitPerUser(seconds, `Diatur oleh ${message.author.tag}`);
                return message.reply(`✅ Slowmode ${channel} diatur menjadi **${seconds} detik**.`);
            }
            await channel.permissionOverwrites.edit(message.guild.roles.everyone, {
                SendMessages: command === 'unlock' ? null : false
            });
            return message.reply(command === 'lock' ? `🔒 ${channel} dikunci untuk @everyone.` : `🔓 ${channel} dibuka kembali.`);
        } catch (error) {
            console.error(`Gagal menjalankan ${command}:`, error);
            return message.reply('❌ Pengaturan channel gagal. Pastikan bot memiliki izin **Manage Channels**.');
        }
    }

    if (command === 'timeout') {
        if (!serverData || !message.member.permissions.has(PermissionsBitField.Flags.ModerateMembers)) {
            return message.reply('❌ Perintah ini memerlukan izin **Moderate Members**.');
        }
        const target = message.mentions.members.first();
        const durasi = parseDurasi(args[1]);
        const reason = args.slice(2).join(' ').slice(0, 500) || 'Tidak ada alasan';
        if (!target || !durasi || durasi > 28 * 86400000 || target.id === message.author.id || target.user.bot) {
            return message.reply('⚠️ Gunakan `ltn timeout @anggota <durasi> [alasan]` (contoh `30m`, `2h`, maksimal 28 hari).');
        }
        try {
            await target.timeout(durasi, reason);
            catatLogMod(guildId, `⏳ ${target.user.tag} di-timeout ${args[1]} oleh ${message.author.tag}. Alasan: ${reason}`, 'timeout');
            return message.reply(`✅ ${target} di-timeout selama **${args[1]}**. Alasan: ${reason}`);
        } catch (error) {
            console.error('Gagal menerapkan timeout:', error);
            return message.reply('❌ Timeout gagal. Periksa izin **Moderate Members** dan hierarki role bot.');
        }
    }

    if (command === 'modsummary') {
        if (!serverData || !message.member.permissions.has(PermissionsBitField.Flags.ManageGuild)) {
            return message.reply('❌ Perintah ini hanya untuk admin dengan izin **Manage Server**.');
        }
        const rentangLabel = args.find(arg => ['24h', '7d'].includes(arg.toLowerCase()))?.toLowerCase() || '24h';
        const kategori = args.find(arg => !['24h', '7d'].includes(arg.toLowerCase()))?.toLowerCase();
        const rentang = rentangLabel === '7d' ? 7 * 86400000 : 86400000;
        const sejak = Date.now() - rentang;
        const events = (adminLogs[guildId] || []).filter(item =>
            item.at >= sejak && (!kategori || item.type.toLowerCase() === kategori)
        );
        const counts = events.reduce((hasil, item) => {
            hasil[item.type] = (hasil[item.type] || 0) + 1;
            return hasil;
        }, {});
        const ringkasan = Object.entries(counts).map(([type, count]) => `• ${type}: **${count}**`).join('\n') || 'Belum ada aktivitas tercatat.';
        return message.reply({ embeds: [new EmbedBuilder().setColor(THEME_COLOR).setTitle(`📊 Ringkasan Moderasi (${rentangLabel === '7d' ? '7 hari' : '24 jam'})`).setDescription(`${kategori ? `Filter kategori: **${kategori}**\n` : ''}${ringkasan}\n\nTotal: **${events.length}** event.`)] });
    }

    if (command === 'backup') {
        if (!serverData || !message.member.permissions.has(PermissionsBitField.Flags.ManageGuild)) {
            return message.reply('❌ Perintah ini hanya untuk admin dengan izin **Manage Server**.');
        }
        const aksi = args[0]?.toLowerCase();
        if (!Array.isArray(adminBackups[guildId])) adminBackups[guildId] = [];
        if (aksi === 'buat') {
            const snapshot = {
                id: `${Date.now()}`,
                createdAt: Date.now(),
                settings: JSON.parse(JSON.stringify(serverData.settings)),
                filter: JSON.parse(JSON.stringify(serverData.filter)),
                voice: {
                    lobbyId: serverData.voice.lobbyId || null,
                    categoryId: serverData.voice.categoryId || null
                },
                confessionChannelId: serverData.confessions.channelId || null,
                modLogChannelId: modLogConfig[guildId] || null
            };
            adminBackups[guildId].push(snapshot);
            if (adminBackups[guildId].length > 10) adminBackups[guildId].shift();
            simpanAdminBackups();
            return message.reply(`✅ Backup konfigurasi dibuat dengan ID \`${snapshot.id}\`. Backup hanya mencakup pengaturan bot, bukan saldo/anggota.`);
        }
        if (aksi === 'daftar') {
            const list = adminBackups[guildId].map(item => `• \`${item.id}\` — <t:${Math.floor(item.createdAt / 1000)}:R>`).join('\n');
            return message.reply(list ? `📦 **Backup konfigurasi:**\n${list}` : '📦 Belum ada backup. Gunakan `ltn backup buat`.');
        }
        if (aksi === 'pulihkan') {
            const snapshot = adminBackups[guildId].find(item => item.id === args[1]);
            if (!snapshot) return message.reply('⚠️ Backup tidak ditemukan. Gunakan `ltn backup daftar`.');
            Object.assign(serverData, {
                settings: JSON.parse(JSON.stringify(snapshot.settings)),
                filter: JSON.parse(JSON.stringify(snapshot.filter)),
                voice: {
                    ...serverData.voice,
                    lobbyId: snapshot.voice.lobbyId,
                    categoryId: snapshot.voice.categoryId
                }
            });
            if (Object.prototype.hasOwnProperty.call(snapshot, 'confessionChannelId')) {
                serverData.confessions.channelId = snapshot.confessionChannelId || null;
            }
            if (snapshot.modLogChannelId) modLogConfig[guildId] = snapshot.modLogChannelId;
            else delete modLogConfig[guildId];
            simpanModLog();
            simpanOwoState();
            return message.reply(`✅ Konfigurasi dipulihkan dari backup \`${snapshot.id}\`.`);
        }
        return message.reply('⚠️ Gunakan `ltn backup buat`, `ltn backup daftar`, atau `ltn backup pulihkan <id>`.');
    }

    if (command === 'filter') {
        if (!message.guild || !message.member) {
            return message.reply('⚠️ Perintah filter hanya dapat digunakan di server Discord.');
        }
        if (!message.member.permissions.has(PermissionsBitField.Flags.ManageMessages)) {
            return message.reply('❌ Hanya pengguna dengan izin **Manage Messages** yang dapat mengelola filter.');
        }

        const aksi = args.shift()?.toLowerCase();
        const kata = args.join(' ').trim();
        const kataServer = serverData.filter.words;

        if (aksi === 'tambah') {
            const kataNormal = normalisasiTeks(kata);
            if (!kataNormal || kataNormal.length > 100) {
                return message.reply('⚠️ Masukkan kata atau frasa dengan panjang 1–100 karakter. Contoh: `ltn filter tambah kata kasar`');
            }
            if ([...filterData.globalWords, ...kataServer].some(item => normalisasiTeks(item) === kataNormal)) {
                return message.reply('ℹ️ Kata atau frasa tersebut sudah ada di filter.');
            }

            kataServer.push(kataNormal);
            simpanKataFilter();
            return message.reply(`✅ Kata/frasa **${kataNormal}** berhasil ditambahkan ke filter.`);
        }

        if (aksi === 'hapus') {
            const kataNormal = normalisasiTeks(kata);
            const index = kataServer.findIndex(item => normalisasiTeks(item) === kataNormal);
            if (!kataNormal || index === -1) {
                return message.reply('⚠️ Kata atau frasa server tidak ditemukan. Kata bawaan global tidak dapat dihapus lewat command ini.');
            }

            const [kataDihapus] = kataServer.splice(index, 1);
            simpanKataFilter();
            return message.reply(`✅ Kata/frasa **${kataDihapus}** berhasil dihapus dari filter.`);
        }

        if (aksi === 'daftar') {
            const semuaKata = [...new Set([...filterData.globalWords, ...kataServer])];
            if (semuaKata.length === 0) return message.reply('📋 Belum ada kata atau frasa di filter.');

            const daftar = semuaKata.slice(0, 50).map((item, index) => `${index + 1}. ${item}`).join('\n');
            const tambahan = semuaKata.length > 50 ? `\n...dan ${semuaKata.length - 50} lainnya.` : '';
            return message.reply(`📋 **Daftar kata/frasa filter:**\n${daftar}${tambahan}`.slice(0, 2000));
        }

        if (aksi === 'ignore-channel' || aksi === 'unignore-channel') {
            const channel = message.mentions.channels.first();
            if (!channel) return message.reply('⚠️ Sebutkan channel, contoh: `ltn filter ignore-channel #umum`.');
            const list = serverData.filter.ignoredChannels;
            const index = list.indexOf(channel.id);
            if (aksi === 'ignore-channel') {
                if (index !== -1) return message.reply('ℹ️ Channel tersebut sudah dikecualikan.');
                list.push(channel.id);
                simpanKataFilter();
                return message.reply(`✅ Filter kata dikecualikan di ${channel}.`);
            }
            if (index === -1) return message.reply('ℹ️ Channel tersebut tidak ada dalam daftar pengecualian.');
            list.splice(index, 1);
            simpanKataFilter();
            return message.reply(`✅ Pengecualian filter di ${channel} dihapus.`);
        }

        if (aksi === 'ignore-role' || aksi === 'unignore-role') {
            const role = message.mentions.roles.first();
            if (!role) return message.reply('⚠️ Sebutkan role, contoh: `ltn filter ignore-role @Moderator`.');
            const list = serverData.filter.ignoredRoles;
            const index = list.indexOf(role.id);
            if (aksi === 'ignore-role') {
                if (index !== -1) return message.reply('ℹ️ Role tersebut sudah dikecualikan.');
                list.push(role.id);
                simpanKataFilter();
                return message.reply(`✅ Anggota dengan role ${role} dikecualikan dari filter kata.`);
            }
            if (index === -1) return message.reply('ℹ️ Role tersebut tidak ada dalam daftar pengecualian.');
            list.splice(index, 1);
            simpanKataFilter();
            return message.reply(`✅ Pengecualian filter untuk role ${role} dihapus.`);
        }

        return message.reply('⚠️ Gunakan `ltn filter tambah/hapus/daftar`, `ignore-channel #channel`, atau `ignore-role @role` (gunakan `unignore-...` untuk membatalkan).');
    }

    if (!message.isSlashCommand && serverData && message.member &&
        !serverData.filter.ignoredChannels.includes(message.channel.id) &&
        !message.member.roles.cache.some(role => serverData.filter.ignoredRoles.includes(role.id))) {
        const kataFilter = [...filterData.globalWords, ...serverData.filter.words];
        const teksPesan = ` ${normalisasiTeks(message.content)} `;
        const terdeteksi = kataFilter.some(kata => {
            const kataNormal = normalisasiTeks(kata);
            return kataNormal && teksPesan.includes(` ${kataNormal} `);
        });

        if (terdeteksi) {
            try {
                await message.delete();
                catatLogMod(guildId, `🧹 Pesan dari ${message.author.tag} dihapus oleh filter di ${message.channel}.`, 'filter');
            } catch (error) {
                console.error('Gagal menghapus pesan yang melanggar filter:', error);
                return message.reply('⚠️ Pesan terdeteksi oleh filter, tetapi bot gagal menghapusnya. Periksa izin **Manage Messages** bot.')
                    .catch(replyError => console.error('Gagal mengirim peringatan filter:', replyError));
            }

            try {
                const peringatan = await message.channel.send(`${message.author}, pesanmu dihapus karena mengandung kata atau frasa yang difilter.`);
                setTimeout(() => peringatan.delete().catch(error => {
                    console.error('Gagal menghapus pesan peringatan filter:', error);
                }), 5000);
            } catch (error) {
                console.error('Gagal mengirim peringatan filter:', error);
            }
            return;
        }
    }

    if (!isCommand && serverData) {
        const autoResponses = ambilPengaturanAutoRespons(serverData);
        const aturan = serverData.settings.autoResponsesEnabled
            ? autoResponses.find(item => item && typeof item.trigger === 'string' && pesanMengandungPemicu(message.content, item.trigger))
            : null;
        if (aturan && typeof aturan.response === 'string' && aturan.response.trim()) {
            try {
                await message.channel.send({
                    content: aturan.response.slice(0, 1800),
                    allowedMentions: { parse: [] }
                });
            } catch (error) {
                console.error('Gagal mengirim balasan otomatis:', error);
            }
        }
    }

    if (serverData && !message.isSlashCommand) {
        const xpPemain = ambilDataPemain(serverData, message.author.id, guildId);
        await berikanXP(message, xpPemain);
    }
    if (isCommand && MUSIC_COMMANDS.has(command)) {
        return prosesCommandMusik(message, command, args);
    }
    if (!isCommand) return;
    if (!serverData) return message.reply('⚠️ Perintah bot hanya dapat digunakan di server Discord.');

    const uangData = economyData.servers[guildId];
    const userId = message.author.id;
    const statePemain = ambilDataPemain(serverData, userId, guildId);

    if (['autorespon', 'auto-respon', 'autoresponse'].includes(command)) {
        if (!message.member.permissions.has(PermissionsBitField.Flags.ManageGuild)) {
            return message.reply('❌ Pengaturan auto-respon hanya dapat digunakan admin dengan izin **Manage Server**.');
        }
        const aturan = ambilPengaturanAutoRespons(serverData);
        const aksi = args[0]?.toLowerCase();
        const isiAksi = message.content.slice(prefixMatch[0].length + commandInput.length).trim().replace(/^\S+\s*/, '');

        if (aksi === 'tambah' || aksi === 'add') {
            const pemisah = isiAksi.indexOf('|');
            if (pemisah < 0) {
                return message.reply('⚠️ Format: `ltn autorespon tambah <kata> | <balasan>`\nContoh: `ltn autorespon tambah hi | hallo!`');
            }
            const triggerAsli = isiAksi.slice(0, pemisah).trim();
            const response = isiAksi.slice(pemisah + 1).trim();
            const trigger = normalisasiTeks(triggerAsli);
            if (!trigger || triggerAsli.length > 80 || triggerAsli.toLowerCase().startsWith(PREFIX)) {
                return message.reply('⚠️ Kata pemicu harus 1–80 karakter dan bukan command bot.');
            }
            if (!response || response.length > 1800) {
                return message.reply('⚠️ Balasan harus berisi 1–1.800 karakter.');
            }
            if (aturan.some(item => item && normalisasiTeks(item.trigger || '') === trigger)) {
                return message.reply('ℹ️ Kata atau frasa pemicu tersebut sudah terdaftar.');
            }
            if (aturan.length >= 50) {
                return message.reply('⚠️ Batas auto-respon adalah 50 aturan per server. Hapus aturan lama terlebih dahulu.');
            }
            aturan.push({ trigger: triggerAsli, response });
            serverData.settings.autoResponsesEnabled = true;
            simpanOwoState();
            return message.reply(`✅ Auto-respon ditambahkan: **${amanUntukTeksDiscord(triggerAsli)}** → balasan siap digunakan.`);
        }

        if (aksi === 'hapus' || aksi === 'remove') {
            const pemicu = normalisasiTeks(isiAksi);
            const index = aturan.findIndex(item => item && normalisasiTeks(item.trigger || '') === pemicu);
            if (!pemicu || index < 0) return message.reply('⚠️ Pemicu tidak ditemukan. Gunakan `ltn autorespon daftar` untuk melihat aturan.');
            const [dihapus] = aturan.splice(index, 1);
            simpanOwoState();
            return message.reply(`✅ Auto-respon **${amanUntukTeksDiscord(dihapus.trigger)}** dihapus.`);
        }

        if (aksi === 'daftar' || aksi === 'list') {
            if (!aturan.length) return message.reply('📋 Belum ada auto-respon. Tambahkan dengan `ltn autorespon tambah <kata> | <balasan>`.');
            const daftar = aturan.slice(0, 25).map((item, index) =>
                `${index + 1}. **${amanUntukTeksDiscord(item.trigger)}** → ${amanUntukTeksDiscord(item.response)}`
            ).join('\n');
            const status = serverData.settings.autoResponsesEnabled ? 'Aktif' : 'Nonaktif';
            return message.reply(`🤖 **Auto-respon • ${status}**\n${daftar}${aturan.length > 25 ? `\n...dan ${aturan.length - 25} aturan lainnya.` : ''}`.slice(0, 1900));
        }

        if (aksi === 'aktif' || aksi === 'on') {
            serverData.settings.autoResponsesEnabled = true;
            simpanOwoState();
            return message.reply('✅ Auto-respon diaktifkan.');
        }

        if (aksi === 'nonaktif' || aksi === 'off') {
            serverData.settings.autoResponsesEnabled = false;
            simpanOwoState();
            return message.reply('⏸️ Auto-respon dinonaktifkan. Aturan yang tersimpan tidak dihapus.');
        }

        return message.reply('⚠️ Perintah: `ltn autorespon tambah <kata> | <balasan>`, `hapus <kata>`, `daftar`, `aktif`, atau `nonaktif`.');
    }

    if (command === 'economy' || command === 'ekonomi') {
        if (!message.member.permissions.has(PermissionsBitField.Flags.ManageGuild)) {
            return message.reply('❌ Hanya admin dengan izin **Manage Server** yang dapat mengatur ekonomi.');
        }
        const aksi = args[0]?.toLowerCase();
        if (aksi === 'set' && args[1]?.toLowerCase() === 'daily') {
            const hadiah = Number(args[2]);
            if (!Number.isSafeInteger(hadiah) || hadiah < 0 || hadiah > 1000000000) {
                return message.reply('⚠️ Hadiah daily harus angka 0–1.000.000.000.');
            }
            serverData.settings.dailyReward = hadiah;
            simpanOwoState();
            return message.reply(`✅ Hadiah daily server diatur menjadi **${formatUang(hadiah)} koin**.`);
        }
        if (aksi === 'set' && args[1]?.toLowerCase() === 'start') {
            const saldoAwal = Number(args[2]);
            if (!Number.isSafeInteger(saldoAwal) || saldoAwal < 0 || saldoAwal > 1000000000) {
                return message.reply('⚠️ Saldo awal harus angka 0–1.000.000.000.');
            }
            serverData.settings.startingBalance = saldoAwal;
            simpanOwoState();
            return message.reply(`✅ Saldo awal pemain baru diatur menjadi **${formatUang(saldoAwal)} koin**.`);
        }
        return message.reply(`⚙️ Pengaturan ekonomi:\nDaily: **${formatUang(serverData.settings.dailyReward)} koin**\nSaldo awal: **${formatUang(serverData.settings.startingBalance)} koin**\nGunakan \`ltn economy set daily <jumlah>\` atau \`ltn economy set start <jumlah>\`.`);
    }

    // Perintah !kick @user
    if (command === 'kick') {
        if (!message.member.permissions.has(PermissionsBitField.Flags.KickMembers)) return message.reply('❌ Izin ditolak.');
        const target = message.mentions.members.first();
        if (!target) return message.reply('⚠️ Sebutkan (mention) orang yang ingin di-kick!');
        try {
            await target.kick();
            message.reply(`✅ Berhasil mengeluarkan ${target.user.tag}.`);
            catatLogMod(guildId, `👢 ${message.author.tag} mengeluarkan ${target.user.tag} dari server.`, 'kick');
        } catch (error) {
            message.reply('❌ Gagal. Pastikan role bot lebih tinggi dari target.');
        }
    }

    // Perintah !clear 10
    if (command === 'clear') {
        if (!message.member.permissions.has(PermissionsBitField.Flags.ManageMessages)) return message.reply('❌ Izin ditolak.');
        const amount = parseInt(args[0]);
        if (isNaN(amount) || amount < 1 || amount > 100) return message.reply('⚠️ Masukkan angka 1 - 100.');
        try {
            const deleted = await message.channel.bulkDelete(amount, true);
            message.channel.send(`✅ Menghapus ${deleted.size} pesan.`)
                .then(msg => setTimeout(() => msg.delete().catch(() => null), 3000))
                .catch(() => null);
            catatLogMod(guildId, `🧹 ${message.author.tag} menghapus ${deleted.size} pesan di ${message.channel}.`, 'clear');
            return;
        } catch (error) {
            console.error('Gagal menjalankan ltn clear:', error);
            return message.reply('❌ Gagal menghapus pesan. Pastikan bot punya izin **Manage Messages** dan pesan belum lebih dari 14 hari.').catch(() => null);
        }
    }

    if (command === 'vc') {
        const aksi = args.shift()?.toLowerCase();
        const mentionChannels = [...message.mentions.channels.values()];
        if (!serverData || !message.member) {
            return message.reply('❌ Command voice hanya dapat digunakan di dalam server Discord.');
        }

        if (aksi === 'setup') {
            if (!message.member.permissions.has(PermissionsBitField.Flags.ManageChannels)) {
                return message.reply('❌ Pengaturan lobby voice memerlukan izin **Manage Channels**.');
            }
            const lobby = mentionChannels[0] || message.member.voice.channel;
            if (!lobby || ![ChannelType.GuildVoice, ChannelType.GuildStageVoice].includes(lobby.type)) {
                return message.reply('⚠️ Sebutkan lobby voice atau masuk ke channel voice lalu gunakan `ltn vc setup`.');
            }
            serverData.voice.lobbyId = lobby.id;
            serverData.voice.categoryId = lobby.parentId || null;
            simpanOwoState();
            return message.reply(`✅ Lobby voice sementara diatur ke **${lobby.name}**. Anggota yang masuk akan dibuatkan channel voice otomatis.`);
        }

        if (aksi === 'panel' && (args[0]?.toLowerCase() === 'off' || args[0]?.toLowerCase() === 'setup' || mentionChannels.length > 0)) {
            if (!message.member.permissions.has(PermissionsBitField.Flags.ManageGuild)) {
                return message.reply('❌ Mengatur panel voice bersama memerlukan izin **Manage Server**.');
            }
            if (args[0]?.toLowerCase() === 'off') {
                delete serverData.voice.panelChannelId;
                delete serverData.voice.panelMessageId;
                simpanOwoState();
                return message.reply('✅ Panel voice bersama dinonaktifkan. Panel lama tidak lagi dapat menjalankan aksi.');
            }
            const channel = mentionChannels.find(item => item.type === ChannelType.GuildText || item.type === ChannelType.GuildAnnouncement);
            if (!channel || !channel.isTextBased() || typeof channel.send !== 'function') {
                return message.reply('⚠️ Sebutkan channel teks. Contoh: `ltn vc panel #voice-panel` atau `ltn vc panel setup #voice-panel`.');
            }
            try {
                let panelMessage = null;
                if (serverData.voice.panelChannelId === channel.id && serverData.voice.panelMessageId) {
                    try {
                        panelMessage = await channel.messages.fetch(serverData.voice.panelMessageId);
                    } catch (error) {
                        console.error('Panel voice bersama sebelumnya tidak dapat ditemukan; membuat panel baru:', error);
                    }
                }
                const panelPayload = {
                    content: '',
                    ...buatPanelVoiceBersama(guildId)
                };
                if (panelMessage) await panelMessage.edit(panelPayload);
                else panelMessage = await channel.send(panelPayload);
                serverData.voice.panelChannelId = channel.id;
                serverData.voice.panelMessageId = panelMessage.id;
                simpanOwoState();
                return message.reply(`✅ Panel voice bersama berhasil dikirim atau diperbarui di ${channel}.`);
            } catch (error) {
                console.error('Gagal mengirim atau memperbarui panel voice bersama:', error);
                return message.reply('❌ Panel gagal dikirim. Pastikan bot memiliki izin **View Channel**, **Send Messages**, dan **Embed Links** di channel tujuan.');
            }
        }

        if (aksi === 'owner' || aksi === 'pemilik') {
            const voice = message.member.voice.channel;
            if (!voice) return message.reply('⚠️ Masuk ke voice channel untuk melihat pemiliknya.');
            const ownerId = serverData.voice.rooms[voice.id];
            if (!ownerId) return message.reply('ℹ️ Voice channel ini bukan channel sementara yang dikelola bot.');
            return message.reply(`👑 Pemilik **${voice.name}** adalah <@${ownerId}>.`);
        }

        const voice = message.member.voice.channel;
        if (!voice) return message.reply('⚠️ Masuk ke voice channel milikmu untuk memakai pengaturan voice.');
        const pemilikId = serverData.voice.rooms[voice.id];
        if (!pemilikId) return message.reply('ℹ️ Command ini hanya berlaku di voice sementara yang dibuat bot.');
        if (aksi === 'panel') {
            if (pemilikId !== message.author.id) {
                return message.reply(`❌ Hanya pemilik channel (<@${pemilikId}>) yang dapat menampilkan panel.`);
            }
            try {
                await voice.send({
                    content: `${message.author}, berikut panel pengaturan untuk voice sementara milikmu:`,
                    ...buatPanelVoice(voice, pemilikId)
                });
                return message.reply(`✅ Panel pengaturan berhasil dikirim ke chat **${voice.name}**.`);
            } catch (error) {
                console.error('Gagal mengirim panel voice melalui command:', error);
                return message.reply('❌ Panel gagal dikirim ke chat voice. Pastikan bot memiliki izin **View Channel** dan **Send Messages** di voice channel tersebut.');
            }
        }
        if (pemilikId !== message.author.id) return message.reply(`❌ Hanya pemilik channel (<@${pemilikId}>) yang dapat mengubah pengaturannya.`);

        try {
            if (aksi === 'lock') {
                await voice.permissionOverwrites.edit(message.guild.roles.everyone, { Connect: false });
                return message.reply(`🔒 **${voice.name}** dikunci. Anggota lain tidak dapat bergabung.`);
            }
            if (aksi === 'unlock') {
                await voice.permissionOverwrites.edit(message.guild.roles.everyone, { Connect: null });
                await voice.permissionOverwrites.edit(message.author.id, { ViewChannel: true, Connect: true, Speak: true });
                return message.reply(`🔓 **${voice.name}** dibuka kembali.`);
            }
            if (aksi === 'limit') {
                const limit = Number(args[0]);
                if (!Number.isInteger(limit) || limit < 0 || limit > 99) {
                    return message.reply('⚠️ Batas anggota harus 0–99. Gunakan `0` untuk tanpa batas.');
                }
                await voice.setUserLimit(limit);
                return message.reply(`✅ Batas anggota **${voice.name}** diatur ke **${limit === 0 ? 'tanpa batas' : limit}**.`);
            }
            if (aksi === 'name') {
                const nama = args.join(' ').trim();
                if (!nama || nama.length > 100) return message.reply('⚠️ Masukkan nama channel dengan panjang 1–100 karakter.');
                await voice.setName(nama);
                return message.reply(`✅ Nama voice channel diubah menjadi **${nama}**.`);
            }
            if (aksi === 'transfer') {
                const target = message.mentions.members.first();
                if (!target || target.user.bot || target.id === message.author.id || target.voice.channelId !== voice.id) {
                    return message.reply('⚠️ Sebutkan anggota lain yang sedang berada di voice channel ini.');
                }
                await voice.permissionOverwrites.edit(target.id, { ViewChannel: true, Connect: true, Speak: true });
                await voice.permissionOverwrites.edit(pemilikId, { ViewChannel: null, Connect: null, Speak: null });
                serverData.voice.rooms[voice.id] = target.id;
                simpanOwoState();
                return message.reply(`👑 Kepemilikan **${voice.name}** dipindahkan ke ${target}.`);
            }
            if (aksi === 'kick') {
                const target = message.mentions.members.first();
                if (!target || target.user.bot || target.id === message.author.id || target.voice.channelId !== voice.id) {
                    return message.reply('⚠️ Sebutkan anggota lain yang sedang berada di voice channel ini.');
                }
                await target.voice.disconnect('Dikeluarkan oleh pemilik voice sementara');
                return message.reply(`🔌 ${target.user.tag} dikeluarkan dari **${voice.name}**.`);
            }
        } catch (error) {
            console.error(`Gagal menjalankan command vc ${aksi}:`, error);
            return message.reply('❌ Command voice gagal. Pastikan bot memiliki izin **Manage Channels** dan **Move Members**.');
        }

        return message.reply('⚠️ Command: `ltn vc setup`, `owner`, `panel [#channel|off]`, `lock`, `unlock`, `limit <0-99>`, `name <nama>`, `transfer @user`, atau `kick @user`.');
    }

    // Perintah !mutevc
    if (command === 'mutevc') {
        const voiceChannel = message.member.voice.channel;
        if (!voiceChannel) return message.reply('⚠️ Anda harus berada di Voice Channel!');
        const pemilikVoice = serverData.voice.rooms[voiceChannel.id] === message.author.id;
        if (!pemilikVoice && !message.member.permissions.has(PermissionsBitField.Flags.MuteMembers)) {
            return message.reply('❌ Perintah ini memerlukan izin **Mute Members** atau kepemilikan voice sementara.');
        }
        for (const [memberID, member] of voiceChannel.members) {
            if (!member.user.bot) await member.voice.setMute(true);
        }
        message.reply(`🔇 Semua anggota di **${voiceChannel.name}** di-mute.`);
        catatLogMod(guildId, `🔇 ${message.author.tag} mute semua anggota di ${voiceChannel.name}.`, 'mutevc');
    }

    // Perintah !unmutevc
    if (command === 'unmutevc') {
        const voiceChannel = message.member.voice.channel;
        if (!voiceChannel) return message.reply('⚠️ Anda harus berada di Voice Channel!');
        const pemilikVoice = serverData.voice.rooms[voiceChannel.id] === message.author.id;
        if (!pemilikVoice && !message.member.permissions.has(PermissionsBitField.Flags.MuteMembers)) {
            return message.reply('❌ Perintah ini memerlukan izin **Mute Members** atau kepemilikan voice sementara.');
        }
        for (const [memberID, member] of voiceChannel.members) {
            await member.voice.setMute(false);
        }
        message.reply(`🔊 Mute dibuka untuk **${voiceChannel.name}**.`);
        catatLogMod(guildId, `🔊 ${message.author.tag} unmute anggota di ${voiceChannel.name}.`, 'unmutevc');
    }

    // Perintah !dc @user
    if (command === 'dc') {
        const target = message.mentions.members.first();
        if (!target || !target.voice.channel) return message.reply('⚠️ Target tidak ada di Voice Channel.');
        const voicePemilik = message.member.voice.channel;
        const pemilikBolehDisconnect = voicePemilik &&
            voicePemilik.id === target.voice.channelId &&
            serverData.voice.rooms[voicePemilik.id] === message.author.id;
        if (!pemilikBolehDisconnect && !message.member.permissions.has(PermissionsBitField.Flags.MoveMembers)) {
            return message.reply('❌ Perintah ini memerlukan izin **Move Members** atau kepemilikan voice sementara.');
        }
        await target.voice.disconnect();
        message.reply(`🔌 ${target.user.tag} diputus dari obrolan suara.`);
        catatLogMod(guildId, `🔌 ${message.author.tag} disconnect ${target.user.tag} dari voice channel.`, 'dc');
    }
    
    // ==========================================
    // EKONOMI COWONCY & MINI-GAMES
    // ==========================================
    if (command === 'top' || command === 'leaderboard') {
        const pemainTeratas = Object.entries(uangData)
            .filter(([id, saldo]) => id !== BOT_OWNER_ID && /^\d{17,20}$/.test(id) && Number.isSafeInteger(saldo) && saldo >= 0)
            .sort((a, b) => b[1] - a[1]);

        if (pemainTeratas.length === 0) return message.reply('📊 Belum ada data saldo untuk ditampilkan.');

        const pemilik = message.author.id;
        const halaman = (indeks) => {
            const potongan = pemainTeratas.slice(indeks * 10, indeks * 10 + 10);
            const daftarTop = potongan.map(([id, saldo], posisi) => {
                const rank = indeks * 10 + posisi;
                const medali = ['🥇', '🥈', '🥉'];
                return `${medali[rank] || `**${rank + 1}.**`} <@${id}> — **${formatUang(saldo)} koin**`;
            }).join('\n');
            return new EmbedBuilder()
                .setColor(THEME_COLOR)
                .setTitle('🏆 Pemain Terkaya di Server')
                .setDescription(daftarTop)
                .setFooter({ text: `Halaman ${indeks + 1}/${Math.ceil(pemainTeratas.length / 10)}` })
                .setTimestamp();
        };
        const jumlahHalaman = Math.ceil(pemainTeratas.length / 10);
        const buatNavigasi = indeks => new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId('top-prev').setLabel('Sebelumnya').setStyle(ButtonStyle.Secondary).setDisabled(indeks === 0),
            new ButtonBuilder().setCustomId('top-next').setLabel('Berikutnya').setStyle(ButtonStyle.Primary).setDisabled(indeks >= jumlahHalaman - 1)
        );
        const balasanTop = await message.reply({
            embeds: [halaman(0)],
            components: [buatNavigasi(0)],
            allowedMentions: { parse: [] }
        });
        const collector = balasanTop.createMessageComponentCollector({ time: 120000 });
        let halamanAktif = 0;
        collector.on('collect', async interaction => {
            try {
                if (interaction.user.id !== pemilik) {
                    await balasInteraksiAman(interaction, { content: 'Leaderboard ini dibuka oleh pemain lain.', ephemeral: true });
                    return;
                }
                halamanAktif += interaction.customId === 'top-next' ? 1 : -1;
                halamanAktif = Math.max(0, Math.min(jumlahHalaman - 1, halamanAktif));
                await interaction.update({
                    embeds: [halaman(halamanAktif)],
                    components: [buatNavigasi(halamanAktif)]
                });
            } catch (error) {
                if (!apakahErrorInteraksiKedaluwarsa(error)) {
                    console.error('Gagal memproses tombol leaderboard:', error);
                }
            }
        });
        collector.on('end', () => balasanTop.edit({ components: [] }).catch(error => {
            console.error('Gagal menonaktifkan tombol leaderboard:', error);
        }));
        return;
    }

    if (command === 'profile' || command === 'profil') {
        const target = message.mentions.members.first() || message.member;
        if (target.id === message.author.id) {
            return message.reply({
                content: '📊 Buka profil privatmu untuk melihat saldo, daily, level, zoo, dan inventory dalam satu dashboard.',
                components: [new ActionRowBuilder().addComponents(
                    new ButtonBuilder()
                        .setCustomId(`dashboard-open:${message.author.id}:${guildId}`)
                        .setLabel('Buka Dashboard Privat')
                        .setEmoji('📊')
                        .setStyle(ButtonStyle.Primary)
                )]
            });
        }
        const pemain = ambilDataPemain(serverData, target.id, guildId);
        const saldo = uangData[target.id] || 0;
        const progres = Math.min(20, Math.floor((pemain.xp / xpUntukLevel(pemain.level)) * 20));
        const barXp = `${'🟩'.repeat(progres)}${'⬛'.repeat(20 - progres)}`;
        const embed = new EmbedBuilder()
            .setColor(THEME_COLOR)
            .setTitle(`👤 Profil ${target.displayName}`)
            .setThumbnail(target.user.displayAvatarURL({ size: 512 }))
            .addFields(
                { name: 'Level', value: `**${pemain.level}**`, inline: true },
                { name: 'Koin', value: `**${tampilkanSaldo(target.id, saldo)}**`, inline: true },
                { name: 'Hewan', value: `**${Object.values(pemain.zoo).reduce((total, jumlah) => total + (Number.isSafeInteger(jumlah) && jumlah > 0 ? jumlah : 0), 0)}**`, inline: true },
                { name: 'EXP', value: `${barXp}\n**${formatUang(pemain.xp)} / ${formatUang(xpUntukLevel(pemain.level))} EXP**` },
                { name: 'Statistik aktivitas', value: `Pesan aktif: **${pemain.stats.messages || 0}** | Permainan: **${pemain.stats.games || 0}** | Berburu: **${pemain.stats.hunts || 0}** | Streak daily: **${pemain.dailyStreak || 0} hari**` }
            )
            .setTimestamp();
        return message.reply({ embeds: [embed] });
    }

    if (command === 'history' || command === 'riwayat') {
        const target = message.mentions.members.first() || message.member;
        const pemain = ambilDataPemain(serverData, target.id, guildId);
        const riwayat = pemain.history.slice(-10).reverse();
        if (riwayat.length === 0) return message.reply('📜 Belum ada riwayat transaksi atau permainan.');
        const barisRiwayat = riwayat.map(item => {
            const tanggal = new Date(item.at).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' });
            const nominal = item.amount === null ? '' : ` — ${formatUang(Math.abs(item.amount))} koin`;
            return `• \`${tanggal}\` **${item.type}**${nominal}${item.detail ? ` (${item.detail})` : ''}`;
        }).join('\n');
        return message.reply(`📜 **10 riwayat terbaru ${target.displayName}**\n${barisRiwayat}`.slice(0, 2000));
    }
    if (command === 'cash' || command === 'bal' || command === 'saldo') {
        return message.reply(`💰 Saldo koin kamu: **${tampilkanSaldo(userId, uangData[userId])}**.`);
    }

    if (command === 'daily') {
        const hasilDaily = klaimDaily(serverData, statePemain, uangData, userId);
        if (!hasilDaily.ok) {
            const jam = Math.floor(hasilDaily.sisaCooldown / (60 * 60 * 1000));
            const menit = Math.ceil((hasilDaily.sisaCooldown % (60 * 60 * 1000)) / (60 * 1000));
            return message.reply(`⏳ Kamu sudah mengambil daily. Coba lagi dalam **${jam} jam ${menit} menit**.`);
        }
        const shieldNote = hasilDaily.shieldUsed ? '\n🛡️ **Pelindung Streak** otomatis menyelamatkan streak kamu!' : '';
        return message.reply(`🎁 Daily streak **${hasilDaily.streak} hari**! Kamu mendapatkan **${formatUang(hasilDaily.hadiah)} koin**. Saldo sekarang: **${tampilkanSaldo(userId, hasilDaily.saldo)}**.${shieldNote}`);
    }

    if (command === 'quest' || command === 'misi') {
        return message.reply(buatPayloadQuest(guildId, userId, statePemain));
    }

    if (command === 'send' || command === 'pay' || command === 'transfer') {
        const target = message.mentions.members.first();
        const jumlah = parseJumlah(args[1], uangData[userId]);

        if (!target) return message.reply('⚠️ Sebutkan pemain yang ingin kamu beri koin. Contoh: `ltn send @user 1.000`');
        if (target.id === userId) return message.reply('❌ Kamu tidak bisa mengirim koin ke diri sendiri.');
        if (target.user.bot) return message.reply('❌ Kamu tidak bisa mengirim koin ke bot.');
        if (!jumlah) return message.reply('⚠️ Masukkan jumlah positif, format titik ribuan, atau `all`.');
        if (!cukupSaldo(uangData, userId, jumlah)) return message.reply('❌ Saldo koin kamu tidak cukup untuk transfer ini.');

        const statePenerima = ambilDataPemain(serverData, target.id, guildId);
        const saldoPenerima = uangData[target.id] ?? serverData.settings.startingBalance;
        if (!saldoTidakTerbatas(target.id) && !Number.isSafeInteger(saldoPenerima + jumlah)) {
            return message.reply('⚠️ Saldo penerima mencapai batas aman. Transfer dibatalkan.');
        }
        kurangiSaldo(uangData, userId, jumlah);
        tambahSaldo(uangData, target.id, jumlah);
        simpanRiwayat(statePemain, 'transfer keluar', -jumlah, `ke ${target.user.tag}`);
        simpanRiwayat(statePenerima, 'transfer masuk', jumlah, `dari ${message.author.tag}`);
        simpanUang();
        simpanOwoState();
        return message.reply(`💸 Berhasil mengirim **${formatUang(jumlah)} koin** kepada **${target.user.tag}**.`);
    }

    if (command === 'sendall' || command === 'rain') {
        if (!message.member.permissions.has(PermissionsBitField.Flags.ManageGuild)) {
            return message.reply('❌ Pembagian koin ke seluruh anggota hanya dapat dilakukan admin dengan izin **Manage Server**.');
        }
        const jumlahPerOrang = args.length === 1 ? parseJumlah(args[0], 0) : null;
        if (!jumlahPerOrang) {
            return message.reply('⚠️ Masukkan jumlah koin positif untuk setiap anggota. Contoh: `ltn sendall 1.000`.');
        }

        let anggotaServer;
        try {
            anggotaServer = await message.guild.members.fetch();
        } catch (error) {
            console.error('Gagal mengambil seluruh anggota untuk pembagian koin:', error);
            return message.reply('❌ Daftar anggota server gagal dimuat. Pastikan **Server Members Intent** aktif di Developer Portal bot, lalu coba lagi.');
        }
        const penerima = [...anggotaServer.values()].filter(anggota => !anggota.user.bot);
        if (!penerima.length) return message.reply('⚠️ Tidak ada anggota manusia yang dapat menerima koin.');

        const totalBiaya = jumlahPerOrang * penerima.length;
        if (!Number.isSafeInteger(totalBiaya)) {
            return message.reply('⚠️ Total biaya pembagian terlalu besar untuk diproses dengan aman.');
        }
        if (!cukupSaldo(uangData, userId, totalBiaya)) {
            return message.reply(`❌ Saldo admin tidak cukup. Membagikan **${formatUang(jumlahPerOrang)} koin** ke **${formatUang(penerima.length)} anggota** membutuhkan **${formatUang(totalBiaya)} koin**.`);
        }

        const saldoBaruPenerima = new Map();
        for (const anggota of penerima) {
            if (saldoTidakTerbatas(anggota.id)) continue;
            const saldoLama = Object.prototype.hasOwnProperty.call(uangData, anggota.id)
                ? uangData[anggota.id]
                : serverData.settings.startingBalance;
            const saldoBaru = saldoLama + jumlahPerOrang;
            if (!Number.isSafeInteger(saldoLama) || saldoLama < 0 || !Number.isSafeInteger(saldoBaru)) {
                console.error(`Saldo tidak valid atau melewati batas aman saat pembagian koin ke anggota ${anggota.id}.`);
                return message.reply('⚠️ Pembagian dibatalkan karena ada saldo anggota yang tidak valid atau melewati batas aman. Tidak ada koin yang dibagikan.');
            }
            saldoBaruPenerima.set(anggota.id, saldoBaru);
        }

        for (const [anggotaId, saldoBaru] of saldoBaruPenerima) uangData[anggotaId] = saldoBaru;
        kurangiSaldo(uangData, userId, totalBiaya);
        if (penerima.some(anggota => anggota.id === userId)) tambahSaldo(uangData, userId, jumlahPerOrang);
        simpanRiwayat(statePemain, 'pembagian koin keluar', -totalBiaya, `${formatUang(jumlahPerOrang)} koin × ${penerima.length} anggota`);
        for (const anggota of penerima) {
            const statePenerima = ambilDataPemain(serverData, anggota.id, guildId);
            simpanRiwayat(statePenerima, 'pembagian koin masuk', jumlahPerOrang, 'pembagian koin server');
        }
        simpanUang();
        simpanOwoState();
        return message.reply(`🎁 Berhasil membagikan **${formatUang(jumlahPerOrang)} koin** ke setiap **${formatUang(penerima.length)} anggota manusia**. Total dipotong dari saldo admin: **${formatUang(totalBiaya)} koin**.`);
    }

    if (command === 'pray' || command === 'curse') {
        const target = message.mentions.members.first();
        if (!target) return message.reply(`⚠️ Sebutkan pemain yang ingin kamu ${command === 'pray' ? 'doakan' : 'kutuk'}.`);
        if (target.id === userId) return message.reply('😅 Kamu tidak bisa memilih dirimu sendiri.');
        if (target.user.bot) return message.reply('🤖 Pilih pemain sungguhan, bukan bot.');
        const sisaCooldown = 30000 - (Date.now() - (statePemain.lastPrayCurse || 0));
        if (sisaCooldown > 0) return message.reply(`⏳ Tunggu **${Math.ceil(sisaCooldown / 1000)} detik** sebelum menggunakan pray/curse lagi.`);
        statePemain.lastPrayCurse = Date.now();
        simpanOwoState();
        const pesan = command === 'pray'
            ? [`🙏 ${message.author} mendoakan ${target}. Semoga harimu penuh keberuntungan!`, `✨ Doa ${message.author} terkirim untuk ${target}. Semoga semua urusanmu lancar!`, `🌟 ${target} mendapat doa baik dari ${message.author}!`]
            : [`🌩️ ${message.author} mengirim kutukan bercanda kepada ${target}. Semoga sandalmu selalu hilang sebelah!`, `🌀 ${message.author} mengirim kutukan ringan kepada ${target}. Hati-hati dengan dadu hari ini!`, `🌧️ Awan sial sebentar menaungi ${target}, atas ulah ${message.author}!`];
        return message.channel.send(pesan[Math.floor(Math.random() * pesan.length)]);
    }

    if (command === 'shop' || command === 'toko') {
        return message.reply(buatPayloadToko(guildId, userId, serverData, statePemain, uangData));
    }

    if (command === 'buy' || command === 'beli') {
        const idItem = args[0]?.toLowerCase();
        const item = ITEM_TOKO[idItem];
        const jumlah = args[1] === undefined ? 1 : Number(args[1]);
        if (!item) return message.reply('⚠️ Barang tidak ditemukan. Gunakan `ltn shop` untuk melihat toko.');
        if (!Number.isSafeInteger(jumlah) || jumlah < 1 || jumlah > 100) {
            return message.reply('⚠️ Jumlah pembelian harus 1–100.');
        }
        const totalHarga = item.harga * jumlah;
        if (!cukupSaldo(uangData, userId, totalHarga)) return message.reply(`❌ Koin tidak cukup. Harga total: **${formatUang(totalHarga)} koin**.`);
        kurangiSaldo(uangData, userId, totalHarga);
        statePemain.inventory[idItem] = (statePemain.inventory[idItem] || 0) + jumlah;
        simpanRiwayat(statePemain, 'pembelian', -totalHarga, `${item.nama} ×${jumlah}`);
        simpanUang();
        simpanOwoState();
        return message.reply(`✅ Membeli **${item.nama} ×${jumlah}** seharga **${formatUang(totalHarga)} koin**.`);
    }

    if (command === 'inventory' || command === 'inv' || command === 'tas') {
        return message.reply(buatPayloadInventory(guildId, userId, statePemain));
    }

    if (command === 'use' || command === 'pakai') {
        const res = pakaiItemInventory({
            serverData,
            pemain: statePemain,
            uangData,
            userId,
            idItem: args[0]
        });
        return message.reply(res.message);
    }

    if (command === 'hunt') {
        const hasilHunt = berburu(serverData, statePemain, guildId, userId, uangData);
        if (!hasilHunt.ok) return message.reply(`⏳ Kamu perlu istirahat **${Math.ceil(hasilHunt.sisaCooldown / 1000)} detik** sebelum berburu lagi.`);
        const xpRes = await tambahXpPemain(message.member, statePemain, hasilHunt.huntXp, message.channel);
        const tangkapanText = hasilHunt.extraHewan
            ? `**${hasilHunt.hewan.nama}** (*${hasilHunt.hewan.kelangkaan}*) + **${hasilHunt.extraHewan.nama}** (*${hasilHunt.extraHewan.kelangkaan}*) 🔥 **DOUBLE CATCH!**`
            : `**${hasilHunt.hewan.nama}**! Kelangkaan: **${hasilHunt.hewan.kelangkaan}**`;
        const nilaiTotal = hasilHunt.hewan.nilai + (hasilHunt.extraHewan?.nilai || 0);
        const dexText = hasilHunt.newSpecies.length ? `\n📖 Spesies baru terbuka di Dex: **${hasilHunt.newSpecies.join(', ')}**!` : '';
        const msText = hasilHunt.milestonesHit.length
            ? `\n🏆 Milestone Dex: **${hasilHunt.milestonesHit.map(m => `${m.label} (+${formatUang(m.coins)} koin)`).join(', ')}**!`
            : '';
        return message.reply({
            content: `🏹 Kamu berburu dan mendapatkan ${tangkapanText}.${hasilHunt.pakaiUmpan ? ' 🪤 Umpan hoki digunakan.' : ''} Nilai jual: **${formatUang(nilaiTotal)} koin** • ⭐ **+${xpRes.xpDiterima} EXP**.${dexText}${msText}`,
            components: tombolMainLagi(userId, 'hunt', 0)
        });
    }

    if (command === 'zoo') {
        return message.reply(buatPayloadZoo(guildId, userId, message.member, statePemain));
    }

    if (command === 'dex' || command === 'ensiklopedia') {
        return message.reply(buatPayloadZooDex(guildId, userId, message.member, statePemain));
    }

    if (command === 'sell') {
        const mode = args[0]?.toLowerCase();
        if (!['all', 'duplikat', 'dupes', 'dupe'].includes(mode)) {
            return message.reply('⚠️ Gunakan `ltn sell all` untuk menjual semua hewan, atau `ltn sell duplikat` untuk menjual duplikatnya saja.');
        }
        const hasilJual = mode === 'all'
            ? jualZoo(statePemain, uangData, userId)
            : jualDuplikatZoo(statePemain, uangData, userId);
        if (!hasilJual.ok) {
            if (hasilJual.reason === 'saldo_limit') return message.reply('⚠️ Saldo setelah penjualan melewati batas aman; tidak ada hewan yang dijual.');
            if (hasilJual.reason === 'overflow') return message.reply('⚠️ Nilai zoo melewati batas aman; tidak ada hewan yang dijual.');
            if (hasilJual.reason === 'no_dupes') return message.reply('🦒 Belum ada hewan duplikat yang bisa dijual (koleksi tiap jenis masih ≤ 1).');
            return message.reply('🦒 Tidak ada hewan yang bisa dijual.');
        }
        return message.reply(`💰 Berhasil menjual **${formatUang(hasilJual.hewanTerjual)} ${mode === 'all' ? 'hewan' : 'hewan duplikat'}** seharga **${formatUang(hasilJual.hasilJual)} koin**.`);
    }

    if (command === 'cf' || command === 'coinflip') {
        const taruhan = parseJumlah(args[0], uangData[userId]);
        if (!taruhan) return message.reply('⚠️ Masukkan taruhan positif atau `all`. Contoh: `ltn cf 1.000`');
        if (!cukupSaldo(uangData, userId, taruhan)) return message.reply('❌ Koin kamu tidak cukup.');
        if (!Number.isSafeInteger(taruhan * 2)) return message.reply('⚠️ Taruhan terlalu besar untuk diproses dengan aman.');
        if (!saldoTidakTerbatas(userId) && !Number.isSafeInteger(uangData[userId] + taruhan)) {
            return message.reply('⚠️ Saldo terlalu besar untuk memproses taruhan dengan aman.');
        }
        const cooldown = mulaiCooldownGame(statePemain, 'cf', COOLDOWN_MINI_GAME);
        if (cooldown > 0) return message.reply(teksCooldownMiniGame(userId, cooldown));

        kurangiSaldo(uangData, userId, taruhan);
        simpanUang();
        let taruhanDiselesaikan = false;
        let pesanKoin = null;
        try {
            pesanKoin = await message.reply(buatPayloadCoinflipV2({ userId, taruhan, status: 'spinning', spinStep: 0 }));
            for (const step of [1, 2]) {
                await jeda(420);
                await pesanKoin.edit(buatPayloadCoinflipV2({ userId, taruhan, status: 'spinning', spinStep: step }));
            }

            const menang = Math.random() < 0.5;
            const infoHasil = await selesaikanHasilMiniGame({
                member: message.member,
                pemain: statePemain,
                uangData,
                userId,
                game: 'cf',
                taruhan,
                menang,
                payoutDasar: menang ? taruhan * 2 : 0,
                detail: menang ? 'menang' : 'kalah',
                notifyChannel: message.channel
            });
            taruhanDiselesaikan = true;
            return await pesanKoin.edit(buatPayloadCoinflipV2({
                userId,
                taruhan,
                status: menang ? 'win' : 'loss',
                payout: infoHasil.payoutTotal,
                streak: infoHasil.streak,
                xp: infoHasil.xpDiterima,
                bonusStreakKoin: infoHasil.bonusStreakKoin,
                saldoText: tampilkanSaldo(userId, uangData[userId]),
                actionRows: tombolMainLagi(userId, 'cf', taruhan)
            }));
        } catch (error) {
            if (!taruhanDiselesaikan) {
                tambahSaldo(uangData, userId, taruhan);
                simpanUang();
            }
            console.error('Gagal memproses coinflip:', error);
            if (pesanKoin) {
                return pesanKoin.edit(buatPayloadMiniGameV2({
                    accentColor: V2_COLOR_ERROR,
                    headerText: taruhanDiselesaikan
                        ? '⚠️ Hasil coinflip sudah disimpan, tetapi pesan gagal diperbarui.'
                        : '⚠️ Coinflip gagal diproses; taruhan sudah dikembalikan.'
                })).catch(replyError => console.error('Gagal memberi tahu pemain tentang coinflip:', replyError));
            }
            return message.reply(taruhanDiselesaikan
                ? '⚠️ Hasil coinflip sudah diproses dan saldo tersimpan, tetapi pesan hasil gagal diperbarui.'
                : '⚠️ Coinflip gagal diproses; taruhan sudah dikembalikan.')
                .catch(replyError => console.error('Gagal memberi tahu pemain tentang coinflip:', replyError));
        }
    }

    if (command === 'slot') {
        const taruhan = parseJumlah(args[0], uangData[userId]);
        if (!taruhan) return message.reply('⚠️ Masukkan taruhan positif atau `all`. Contoh: `ltn s 1.000`');
        if (!cukupSaldo(uangData, userId, taruhan)) return message.reply('❌ Koin kamu tidak cukup.');
        if (!Number.isSafeInteger(taruhan * 5) || (!saldoTidakTerbatas(userId) && !Number.isSafeInteger(uangData[userId] - taruhan + taruhan * 5))) {
            return message.reply('⚠️ Taruhan terlalu besar untuk diproses dengan aman.');
        }
        const cooldown = mulaiCooldownGame(statePemain, 'slot', COOLDOWN_MINI_GAME);
        if (cooldown > 0) return message.reply(teksCooldownMiniGame(userId, cooldown));

        kurangiSaldo(uangData, userId, taruhan);
        simpanUang();
        let taruhanDiselesaikan = false;
        let pesanSlot = null;
        try {
            const hasilSlot = await jalankanSpinSlotV2({
                userId,
                taruhan,
                kirimAwal: async payload => {
                    pesanSlot = await message.reply(payload);
                    return pesanSlot;
                },
                editFrame: payload => pesanSlot.edit(payload)
            });

            const hadiahDasar = hitungHadiahSlot(hasilSlot, taruhan);
            const infoHasil = await selesaikanHasilMiniGame({
                member: message.member,
                pemain: statePemain,
                uangData,
                userId,
                game: 'slot',
                taruhan,
                menang: hadiahDasar > 0,
                payoutDasar: hadiahDasar,
                detail: hasilSlot.join(' '),
                notifyChannel: message.channel
            });
            taruhanDiselesaikan = true;
            const statusSlot = hadiahDasar >= taruhan * 5 ? 'jackpot' : hadiahDasar > 0 ? 'win' : 'loss';
            return await pesanSlot.edit(buatPayloadSlotV2({
                userId,
                simbol: hasilSlot,
                taruhan,
                status: statusSlot,
                payout: infoHasil.payoutTotal,
                streak: infoHasil.streak,
                xp: infoHasil.xpDiterima,
                bonusStreakKoin: infoHasil.bonusStreakKoin,
                saldoText: tampilkanSaldo(userId, uangData[userId]),
                actionRows: tombolMainLagi(userId, 'slot', taruhan)
            }));
        } catch (error) {
            if (!taruhanDiselesaikan) {
                tambahSaldo(uangData, userId, taruhan);
                simpanUang();
            }
            console.error('Gagal memproses slot:', error);
            if (pesanSlot) {
                return pesanSlot.edit(buatPayloadMiniGameV2({
                    accentColor: V2_COLOR_ERROR,
                    headerText: taruhanDiselesaikan
                        ? '⚠️ Hasil slot sudah disimpan, tetapi pesan gagal diperbarui.'
                        : '⚠️ Slot gagal diproses; taruhan sudah dikembalikan.'
                })).catch(replyError => console.error('Gagal memberi tahu pemain tentang slot:', replyError));
            }
            return message.reply(taruhanDiselesaikan
                ? '⚠️ Hasil slot sudah diproses dan saldo tersimpan, tetapi pesan hasil gagal diperbarui.'
                : '⚠️ Slot gagal diproses; taruhan sudah dikembalikan.')
                .catch(replyError => console.error('Gagal memberi tahu pemain tentang slot:', replyError));
        }
    }

    if (command === 'mines') {
        const taruhan = parseJumlah(args[0], uangData[userId]);
        const jumlahBom = args[1] === undefined ? 3 : Number(args[1]);
        if (!taruhan) return message.reply('⚠️ Masukkan taruhan positif atau `all`. Contoh: `ltn mines 1.000 3`');
        if (!Number.isInteger(jumlahBom) || jumlahBom < 1 || jumlahBom > 8) {
            return message.reply('⚠️ Jumlah bom harus angka 1–8. Contoh: `ltn mines 1.000 3`.');
        }
        if (!cukupSaldo(uangData, userId, taruhan)) return message.reply('❌ Koin kamu tidak cukup.');
        if (!Number.isSafeInteger(taruhan * MINES_MAX_PAYOUT_MULTIPLIER)) return message.reply('⚠️ Taruhan terlalu besar untuk diproses dengan aman.');
        const cooldown = mulaiCooldownGame(statePemain, 'mines', COOLDOWN_MINI_GAME);
        if (cooldown > 0) return message.reply(teksCooldownMiniGame(userId, cooldown));

        kurangiSaldo(uangData, userId, taruhan);
        statePemain.stats.games = (statePemain.stats.games || 0) + 1;
        catatProgresQuest(statePemain, 'activity', 1);
        simpanRiwayat(statePemain, 'mines mulai', -taruhan, `${jumlahBom} bom`);
        simpanUang();
        simpanOwoState();
        const aman = new Set();
        const pilihan = new Map();
        const nomorRanjau = new Set();
        while (nomorRanjau.size < jumlahBom) {
            nomorRanjau.add(Math.floor(Math.random() * 9));
        }
        let selesai = false;
        let processing = false;
        const hitungCashOut = () => Math.floor(taruhan * pengaliMines(jumlahBom, aman.size));
        const buatTombol = () => buatKomponenMines({
            taruhan, jumlahBom, aman, bom: nomorRanjau, pilihan, selesai, processing
        });
        const buatKartu = (status, extra = {}) => buatTampilanMines({
            userId,
            taruhan,
            jumlahBom,
            jumlahBerlian: aman.size,
            status,
            aman,
            bom: nomorRanjau,
            pilihan,
            streak: extra.streak || 0,
            xp: extra.xp || 0,
            saldoText: extra.saldoText || null,
            actionRows: extra.actionRows || buatTombol()
        });
        const pesanGame = await message.reply(buatKartu('playing'));
        const collector = pesanGame.createMessageComponentCollector({
            time: 120000,
            filter: interaction => interaction.customId.startsWith('mines-')
        });

        collector.on('collect', async interaction => {
            try {
                if (interaction.user.id !== userId) {
                    await balasInteraksiAman(interaction, { content: 'Permainan ini bukan milikmu.', ephemeral: true });
                    return;
                }
                if (selesai || processing) {
                    await balasInteraksiAman(interaction, { content: selesai ? 'Permainan ini sudah selesai.' : 'Tunggu animasi pilihan sebelumnya selesai.', ephemeral: true });
                    return;
                }
                if (interaction.customId === 'mines-cashout') {
                    const hadiah = hitungCashOut();
                    const menang = aman.size > 0;
                    if (menang) {
                        statePemain.gameWinStreak = (statePemain.gameWinStreak || 0) + 1;
                        statePemain.bestGameStreak = Math.max(statePemain.bestGameStreak || 0, statePemain.gameWinStreak);
                    }
                    tambahSaldo(uangData, userId, hadiah);
                    simpanRiwayat(statePemain, 'mines cash out', hadiah - taruhan, `${aman.size} berlian, ${jumlahBom} bom`);
                    simpanUang();
                    simpanOwoState();
                    const xpRes = await tambahXpPemain(message.member, statePemain, menang ? 10 + Math.min(10, aman.size * 2) : 0, message.channel);
                    selesai = true;
                    collector.stop('selesai');
                    await interaction.update(buatKartu('cashout', {
                        streak: statePemain.gameWinStreak,
                        xp: xpRes.xpDiterima,
                        saldoText: tampilkanSaldo(userId, uangData[userId]),
                        actionRows: [...buatTombol(), ...tombolMainLagi(userId, 'mines', taruhan, String(jumlahBom))]
                    }));
                    return;
                }

                const nomor = Number(interaction.customId.slice('mines-cell-'.length));
                if (!Number.isInteger(nomor) || nomor < 0 || nomor > 8 || aman.has(nomor)) {
                    await balasInteraksiAman(interaction, { content: 'Kotak itu tidak valid atau sudah dipilih.', ephemeral: true });
                    return;
                }

                processing = true;
                collector.resetTimer();
                pilihan.set(nomor, 'rolling');
                await interaction.update(buatKartu('rolling'));
                await jeda(650);

                if (nomorRanjau.has(nomor)) {
                    pilihan.set(nomor, 'mine');
                    statePemain.gameWinStreak = 0;
                    selesai = true;
                    simpanUang();
                    simpanRiwayat(statePemain, 'mines kalah', -taruhan, `${aman.size} berlian, ${jumlahBom} bom`);
                    simpanOwoState();
                    collector.stop('selesai');
                    await interaction.editReply(buatKartu('loss', {
                        saldoText: tampilkanSaldo(userId, uangData[userId]),
                        actionRows: [...buatTombol(), ...tombolMainLagi(userId, 'mines', taruhan, String(jumlahBom))]
                    }));
                    return;
                }

                aman.add(nomor);
                pilihan.set(nomor, 'diamond');
                if (aman.size === 9 - jumlahBom) {
                    const hadiah = hitungCashOut();
                    statePemain.gameWinStreak = (statePemain.gameWinStreak || 0) + 1;
                    statePemain.bestGameStreak = Math.max(statePemain.bestGameStreak || 0, statePemain.gameWinStreak);
                    tambahSaldo(uangData, userId, hadiah);
                    simpanRiwayat(statePemain, 'mines jackpot', hadiah - taruhan, `${aman.size} berlian, ${jumlahBom} bom`);
                    simpanUang();
                    simpanOwoState();
                    const xpRes = await tambahXpPemain(message.member, statePemain, 20, message.channel);
                    selesai = true;
                    collector.stop('selesai');
                    await interaction.editReply(buatKartu('win', {
                        streak: statePemain.gameWinStreak,
                        xp: xpRes.xpDiterima,
                        saldoText: tampilkanSaldo(userId, uangData[userId]),
                        actionRows: [...buatTombol(), ...tombolMainLagi(userId, 'mines', taruhan, String(jumlahBom))]
                    }));
                    return;
                }

                processing = false;
                await interaction.editReply(buatKartu('playing'));
            } catch (error) {
                processing = false;
                if (!apakahErrorInteraksiKedaluwarsa(error)) {
                    console.error('Gagal memproses interaksi Mines:', error);
                }
                await balasInteraksiAman(interaction, { content: '⚠️ Aksi Mines gagal diproses. Coba tekan kotak lagi.', ephemeral: true });
            }
        });

        collector.on('end', async (_, alasan) => {
            if (alasan !== 'time' || selesai) return;
            const hadiah = hitungCashOut();
            tambahSaldo(uangData, userId, hadiah);
            simpanRiwayat(statePemain, 'mines cash out otomatis', hadiah - taruhan, `${aman.size} berlian, ${jumlahBom} bom`);
            simpanUang();
            simpanOwoState();
            selesai = true;
            try {
                await pesanGame.edit(buatKartu('timeout', {
                    saldoText: tampilkanSaldo(userId, uangData[userId]),
                    actionRows: [...buatTombol(), ...tombolMainLagi(userId, 'mines', taruhan, String(jumlahBom))]
                }));
            } catch (error) {
                console.error('Gagal memperbarui pesan mines setelah timeout:', error);
            }
        });
        return;
    }

    if (command === 'gamble') {
        const taruhan = parseJumlah(args[0], uangData[userId]);
        if (!taruhan) return message.reply('⚠️ Masukkan taruhan positif atau `all`. Contoh: `ltn gamble 1.000`');
        if (!cukupSaldo(uangData, userId, taruhan)) return message.reply('❌ Koin kamu tidak cukup.');
        if (!saldoTidakTerbatas(userId) && !Number.isSafeInteger(uangData[userId] + taruhan)) {
            return message.reply('⚠️ Saldo terlalu besar untuk memproses taruhan dengan aman.');
        }
        const cooldown = mulaiCooldownGame(statePemain, 'gamble', COOLDOWN_MINI_GAME);
        if (cooldown > 0) return message.reply(teksCooldownMiniGame(userId, cooldown));
        kurangiSaldo(uangData, userId, taruhan);
        simpanUang();
        let taruhanDiselesaikan = false;
        let pesanDadu = null;
        try {
            let angkaPemain = Math.floor(Math.random() * 101);
            let angkaBot = Math.floor(Math.random() * 101);
            pesanDadu = await message.reply(buatPayloadGambleV2({ userId, taruhan, angkaPemain, angkaBot, status: 'rolling' }));
            for (let putaran = 0; putaran < 2; putaran++) {
                await jeda(420);
                angkaPemain = Math.floor(Math.random() * 101);
                angkaBot = Math.floor(Math.random() * 101);
                await pesanDadu.edit(buatPayloadGambleV2({ userId, taruhan, angkaPemain, angkaBot, status: 'rolling' }));
            }
            const menang = angkaPemain > angkaBot;
            const seri = angkaPemain === angkaBot;
            const infoHasil = await selesaikanHasilMiniGame({
                member: message.member,
                pemain: statePemain,
                uangData,
                userId,
                game: 'gamble',
                taruhan,
                menang,
                seri,
                payoutDasar: menang ? taruhan * 2 : 0,
                detail: `${angkaPemain} vs ${angkaBot}`,
                notifyChannel: message.channel
            });
            taruhanDiselesaikan = true;
            return await pesanDadu.edit(buatPayloadGambleV2({
                userId,
                taruhan,
                angkaPemain,
                angkaBot,
                status: seri ? 'draw' : menang ? 'win' : 'loss',
                payout: infoHasil.payoutTotal,
                streak: infoHasil.streak,
                xp: infoHasil.xpDiterima,
                bonusStreakKoin: infoHasil.bonusStreakKoin,
                saldoText: tampilkanSaldo(userId, uangData[userId]),
                actionRows: tombolMainLagi(userId, 'gamble', taruhan)
            }));
        } catch (error) {
            if (!taruhanDiselesaikan) {
                tambahSaldo(uangData, userId, taruhan);
                simpanUang();
            }
            console.error('Gagal memproses gamble:', error);
            if (pesanDadu) {
                return pesanDadu.edit(buatPayloadMiniGameV2({
                    accentColor: V2_COLOR_ERROR,
                    headerText: taruhanDiselesaikan
                        ? '⚠️ Hasil gamble sudah disimpan, tetapi pesan gagal diperbarui.'
                        : '⚠️ Gamble gagal diproses; taruhan sudah dikembalikan.'
                })).catch(replyError => console.error('Gagal memberi tahu pemain tentang gamble:', replyError));
            }
            return message.reply(taruhanDiselesaikan
                ? '⚠️ Hasil gamble sudah diproses dan saldo tersimpan, tetapi pesan hasil gagal diperbarui.'
                : '⚠️ Gamble gagal diproses; taruhan sudah dikembalikan.')
                .catch(replyError => console.error('Gagal memberi tahu pemain tentang gamble:', replyError));
        }
    }

    // ==========================================
    // FITUR RANK CARD, LEVEL ROLE, WORK & GIVEAWAY
    // ==========================================
    if (command === 'rank') {
        const target = message.mentions.members.first() || message.member;
        if (!target || target.user.bot) return message.reply('⚠️ Pilih anggota server yang valid untuk melihat Rank Card.');
        const targetPemain = ambilDataPemain(serverData, target.id, guildId);
        const targetSaldo = uangData[target.id] || 0;
        const { rank } = hitungPeringkatServer(serverData, target.id);
        const highestReward = ambilRoleHadiahTertinggi(message.guild, serverData, targetPemain.level);
        try {
            const cardBuffer = await buatGambarRankCard({
                member: target,
                pemain: targetPemain,
                rank,
                saldo: targetSaldo,
                highestReward
            });
            const attachment = new AttachmentBuilder(cardBuffer, { name: 'rank-card.png' });
            return message.reply({
                files: [attachment],
                components: [new ActionRowBuilder().addComponents(
                    new ButtonBuilder()
                        .setCustomId(`rank:lb:${guildId}:0`)
                        .setLabel('Leaderboard Level')
                        .setEmoji('🏆')
                        .setStyle(ButtonStyle.Primary),
                    new ButtonBuilder()
                        .setCustomId(`rank:rewards:${guildId}`)
                        .setLabel('Level Role Rewards')
                        .setEmoji('🎖️')
                        .setStyle(ButtonStyle.Secondary),
                    new ButtonBuilder()
                        .setCustomId(`rank:themes:${guildId}`)
                        .setLabel('Tema Card')
                        .setEmoji('🎨')
                        .setStyle(ButtonStyle.Secondary)
                )]
            });
        } catch (error) {
            console.error('Gagal membuat Rank Card:', error);
            return message.reply('❌ Gagal merender Rank Card. Coba lagi sebentar.');
        }
    }

    if (command === 'ranktop' || command === 'leveltop') {
        const { embed, totalPages, safePage } = buatEmbedLeaderboardLevel(message.guild, serverData, 0);
        return message.reply({
            embeds: [embed],
            components: buatKomponenLeaderboardLevel(guildId, safePage, totalPages)
        });
    }

    if (command === 'levelrole') {
        if (!serverData || !message.member.permissions.has(PermissionsBitField.Flags.ManageGuild)) {
            return message.reply('❌ Pengaturan Level Role Reward hanya untuk admin server dengan izin **Manage Server**.');
        }
        const sub = args[0]?.toLowerCase();
        if (!sub || sub === 'panel') {
            return message.reply({
                embeds: [buatEmbedDaftarLevelRole(message.guild, serverData)],
                components: buatKomponenPanelLevelRole(guildId, serverData)
            });
        }
        if (sub === 'daftar' || sub === 'list') {
            return message.reply({ embeds: [buatEmbedDaftarLevelRole(message.guild, serverData)] });
        }
        if (sub === 'tambah' || sub === 'add' || sub === 'set') {
            const levelNum = Number(args[1]);
            const targetRole = message.mentions.roles.first() || message.guild.roles.cache.get(args[2]);
            if (!Number.isInteger(levelNum) || levelNum < 1 || levelNum > 500 || !targetRole) {
                return message.reply('⚠️ Format salah. Gunakan: `ltn levelrole tambah <level 1-500> @role` atau jalankan `ltn levelrole` untuk panel interaktif.');
            }
            if (targetRole.managed || targetRole.id === message.guild.roles.everyone.id) {
                return message.reply('❌ Role sistem atau `@everyone` tidak dapat dijadikan Level Role Reward.');
            }
            serverData.settings.levelRoles[String(levelNum)] = targetRole.id;
            simpanOwoState();
            return message.reply(`✅ Role ${targetRole} diatur sebagai hadiah otomatis saat anggota mencapai **Level ${levelNum}**.`);
        }
        if (sub === 'hapus' || sub === 'remove' || sub === 'del') {
            const levelNum = Number(args[1]);
            if (!Number.isInteger(levelNum) || !serverData.settings.levelRoles[String(levelNum)]) {
                return message.reply('⚠️ Milestone level tidak ditemukan. Cek daftar dengan `ltn levelrole daftar`.');
            }
            delete serverData.settings.levelRoles[String(levelNum)];
            simpanOwoState();
            return message.reply(`✅ Level Role Reward untuk **Level ${levelNum}** telah dihapus.`);
        }
        return message.reply('⚠️ Gunakan `ltn levelrole`, `ltn levelrole tambah <level> @role`, `ltn levelrole hapus <level>`, atau `ltn levelrole daftar`.');
    }

    if (command === 'work') {
        return mulaiShiftWork({
            guild: message.guild,
            member: message.member,
            pemain: statePemain,
            replyFn: payload => message.reply(payload),
            xpChannel: message.channel
        });
    }

    if (command === 'giveawaypanel') {
        if (!serverData || !message.member.permissions.has(PermissionsBitField.Flags.ManageGuild)) {
            return message.reply('❌ Pengaturan Giveaway memerlukan izin **Manage Server**.');
        }
        const targetChannel = message.mentions.channels.first() || message.channel;
        if (!targetChannel?.isTextBased()) return message.reply('⚠️ Pilih channel teks tujuan giveaway.');
        const activeCount = Object.values(serverData.giveaways || {}).filter(g => g && !g.ended).length;
        const panelEmbed = new EmbedBuilder()
            .setColor(THEME_COLOR)
            .setTitle('🎁 Pusat Kontrol Giveaway')
            .setDescription(
                `Target channel giveaway: ${targetChannel}\n` +
                `Giveaway aktif saat ini: **${activeCount}**\n\n` +
                'Gunakan tombol di bawah untuk membuat giveaway interaktif baru atau mengelola giveaway yang sedang berjalan / baru selesai.'
            );
        try {
            await message.channel.send({
                embeds: [panelEmbed],
                components: [new ActionRowBuilder().addComponents(
                    new ButtonBuilder()
                        .setCustomId(`giveaway:open-modal:${guildId}:${targetChannel.id}`)
                        .setLabel('Buat Giveaway Baru')
                        .setEmoji('🎁')
                        .setStyle(ButtonStyle.Primary),
                    new ButtonBuilder()
                        .setCustomId(`giveaway:manage:${guildId}`)
                        .setLabel('Kelola Giveaway')
                        .setEmoji('📋')
                        .setStyle(ButtonStyle.Secondary)
                )]
            });
            return message.isSlashCommand
                ? message.reply(`✅ Panel kontrol giveaway dikirim untuk target ${targetChannel}.`)
                : undefined;
        } catch (error) {
            console.error('Gagal mengirim panel giveaway:', error);
            return message.reply('❌ Gagal mengirim panel giveaway. Periksa izin bot di channel ini.');
        }
    }

    if (command === 'giveaway') {
        if (!serverData || !message.member.permissions.has(PermissionsBitField.Flags.ManageGuild)) {
            return message.reply('❌ Perintah Giveaway hanya untuk admin dengan izin **Manage Server**.');
        }
        const sub = args[0]?.toLowerCase();
        if (!sub) {
            return message.reply({
                embeds: [new EmbedBuilder()
                    .setColor(THEME_COLOR)
                    .setTitle('🎉 Panel Cepat Giveaway')
                    .setDescription('Klik tombol di bawah untuk membuat giveaway di channel ini, atau gunakan format:\n`ltn giveaway <durasi> <jumlah-pemenang> <hadiah>`\nContoh: `ltn giveaway 1h 2 Nitro Basic`')],
                components: [new ActionRowBuilder().addComponents(
                    new ButtonBuilder()
                        .setCustomId(`giveaway:open-modal:${guildId}:${message.channel.id}`)
                        .setLabel('Buat Giveaway Baru')
                        .setEmoji('🎁')
                        .setStyle(ButtonStyle.Primary),
                    new ButtonBuilder()
                        .setCustomId(`giveaway:manage:${guildId}`)
                        .setLabel('Kelola Giveaway')
                        .setEmoji('📋')
                        .setStyle(ButtonStyle.Secondary)
                )]
            });
        }
        if (sub === 'daftar' || sub === 'list') {
            const list = Object.values(serverData.giveaways || {})
                .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
                .slice(0, 10)
                .map(g => `• \`${g.id}\` — **${g.prize}** (${g.ended ? 'Selesai' : `Berakhir <t:${Math.floor(g.endsAt / 1000)}:R>`}, ${g.entrants.length} peserta)`)
                .join('\n');
            return message.reply(list ? `🎁 **Daftar Giveaway Terbaru:**\n${list}` : '🎁 Belum ada giveaway di server ini.');
        }
        if (sub === 'akhiri' || sub === 'end') {
            const targetId = args[1];
            if (!targetId) return message.reply('⚠️ Masukkan ID giveaway. Contoh: `ltn giveaway akhiri <id>`');
            const res = await selesaikanGiveaway(guildId, targetId);
            return message.reply(res.ok ? `✅ Giveaway **${res.giveaway.prize}** diakhiri sekarang.` : `❌ ${res.error}`);
        }
        if (sub === 'reroll') {
            const targetId = args[1];
            if (!targetId) return message.reply('⚠️ Masukkan ID giveaway. Contoh: `ltn giveaway reroll <id>`');
            const res = await rerollGiveaway(guildId, targetId);
            return message.reply(res.ok ? `🎲 Reroll berhasil untuk **${res.giveaway.prize}**!` : `❌ ${res.error}`);
        }
        const [durationText, winnerCountRaw, ...prizeParts] = args;
        const prize = prizeParts.join(' ').trim();
        const targetChannel = message.mentions.channels.first() || message.channel;
        const cleanPrize = prize.replace(/<#\d{17,20}>/g, '').trim();
        const created = await buatDanKirimGiveaway({
            guild: message.guild,
            channel: targetChannel,
            hostId: message.author.id,
            durationText,
            winnerCountRaw,
            prize: cleanPrize
        });
        if (!created.ok) return message.reply(`❌ ${created.error}`);
        return message.reply(`✅ Giveaway **${created.giveaway.prize}** dimulai di ${targetChannel}! (ID: \`${created.giveaway.id}\`)`);
    }

    // ==========================================
    // FITUR STATUS BOT, KESEHATAN OWNER, AFK & REMINDER
    // ==========================================
    if (command === 'status') {
        return message.reply(buatPayloadStatusBot());
    }

    if (command === 'bothealth' || command === 'health') {
        if (message.author.id !== BOT_OWNER_ID) {
            return message.reply('🔒 Perintah ini hanya tersedia untuk **Owner Bot**.');
        }
        if (message.isSlashCommand) {
            return message.reply(buatPayloadKesehatanOwner());
        }
        return message.reply({
            content: '🛠️ Buka **Panel Kesehatan Owner** secara privat melalui tombol di bawah agar detail sistem tidak tampil di channel publik.',
            components: [new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                    .setCustomId('status:owner-health')
                    .setLabel('Buka Kesehatan Owner')
                    .setEmoji('🛠️')
                    .setStyle(ButtonStyle.Primary)
            )]
        });
    }

    if (command === 'afk') {
        if (!serverData) return message.reply('⚠️ Fitur AFK hanya dapat digunakan di dalam server Discord.');
        const alasan = args.join(' ').trim().slice(0, 200) || 'Sedang sibuk';
        statePemain.afk = { reason: alasan, since: Date.now() };
        simpanOwoState();
        return message.reply({
            content: `💤 ${message.author} sekarang berstatus **AFK** — **${amanUntukTeksDiscord(alasan)}**`,
            allowedMentions: { parse: [], repliedUser: false }
        });
    }

    if (command === 'reminder' || command === 'remind') {
        if (!args.length) {
            return message.reply(buatPayloadPanelReminder(userId, guildId || 'dm'));
        }
        const durasiArg = args[0];
        const pesanReminder = args.slice(1).join(' ').trim();
        const dibuat = buatReminderBaru({
            userId,
            guildId,
            channelId: message.channel?.id,
            durasiText: durasiArg,
            messageText: pesanReminder
        });
        if (!dibuat.ok) {
            return message.reply(`⚠️ ${dibuat.error}`);
        }
        const unix = Math.floor(dibuat.reminder.remindAt / 1000);
        return message.reply({
            content: `⏰ Pengingat disimpan! Saya akan mengingatkanmu <t:${unix}:R> (<t:${unix}:t>): **${amanUntukTeksDiscord(dibuat.reminder.message)}**`,
            components: [new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                    .setCustomId(`reminder:refresh:${guildId || 'dm'}:${userId}`)
                    .setLabel('Kelola Panel Reminder')
                    .setEmoji('⏰')
                    .setStyle(ButtonStyle.Secondary)
            )]
        });
    }

    // ==========================================
    // FITUR MENU HELP (BANTUAN)
    // ==========================================
    if (command === 'help' || command === 'bantuan') {
        if (args[0]?.toLowerCase() === 'admin') {
            if (!message.guild || !message.member.permissions.has(PermissionsBitField.Flags.ManageGuild)) {
                return message.reply('❌ Bantuan admin hanya tersedia bagi admin server dengan izin **Manage Server**.');
            }
            try {
                await message.author.send({
                    embeds: [buatHelpEmbed('moderasi', true)],
                    components: buatMenuHelp(message.author.id, 'moderasi', true, guildId)
                });
            } catch (error) {
                console.error('Gagal mengirim bantuan admin melalui DM:', error);
                return message.reply('❌ Saya tidak dapat mengirim DM. Aktifkan DM dari anggota server lalu coba `ltn help admin` lagi.');
            }
            return message.reply('🔐 Panduan khusus admin sudah dikirim ke DM agar daftar command tidak terlihat publik.');
        }
        return message.reply({
            embeds: [buatHelpEmbed('ringkasan', false)],
            components: buatMenuHelp(message.author.id, 'ringkasan', false)
        });
    }

    // ==========================================
    // FITUR VOICE
    // ==========================================
    if (command === 'join vc') {
        if (!message.guild || !message.member.permissions.has(PermissionsBitField.Flags.ManageGuild)) {
            return message.reply('❌ Hanya Admin (Manage Server) yang bisa menyuruh saya masuk.');
        }

        const voiceChannel = message.member.voice.channel;
        if (!voiceChannel) {
            return message.reply('❌ Anda harus masuk ke Voice Channel terlebih dahulu agar saya tahu harus bergabung ke mana!');
        }

        joinVoiceChannel({
            channelId: voiceChannel.id,
            guildId: message.guild.id,
            adapterCreator: message.guild.voiceAdapterCreator,
        });

        return message.reply(`✅ Berhasil bergabung ke **${voiceChannel.name}**. Saya akan tetap di sini sampai dikeluarkan dari channel.`);
    }

    if (command === 'leave vc') {
        return message.reply('⚠️ Saya tidak bisa keluar lewat command. Untuk mengeluarkan saya, gunakan Kick pada Little Nook dari daftar anggota Voice Channel.');
    }
}

client.on('messageCreate', async message => {
    try {
        await prosesPesan(message);
    } catch (error) {
        if (apakahErrorInteraksiKedaluwarsa(error)) return;
        console.error('Gagal memproses messageCreate:', error);
    }
});

function buatMentionsSlash(guild, content) {
    const collect = (pattern, cache) => {
        const result = new Collection();
        for (const [, id] of content.matchAll(pattern)) {
            const mention = cache.get(id);
            if (mention) result.set(id, mention);
        }
        return result;
    };

    return {
        members: collect(/<@!?(\d{17,20})>/g, guild.members.cache),
        channels: collect(/<#(\d{17,20})>/g, guild.channels.cache),
        roles: collect(/<@&(\d{17,20})>/g, guild.roles.cache)
    };
}

async function jalankanSlashCommand(interaction) {
    if (!interaction.guild || !interaction.channel) {
        await balasInteraksiAman(interaction, { content: '⚠️ Command ini hanya dapat digunakan di dalam server Discord.', ephemeral: true });
        return;
    }

    try {
        const input = interaction.options.getString('input') || '';
        const slashPhoto = interaction.commandName === 'confess' ? interaction.options.getAttachment('photo') : null;
        const slashColor = interaction.commandName === 'confess' ? (interaction.options.getString('color') || '') : '';
        if (interaction.commandName === 'confess' && !input.trim() && !slashPhoto && !slashColor.trim()) {
            const serverData = ambilDataServer(interaction.guild.id);
            if (!serverData.confessions.channelId) {
                await balasInteraksiAman(interaction, {
                    content: '❌ Anonymous confessions are not configured on this server. Ask an admin to run `ltn confesspanel #channel`.',
                    ephemeral: true
                });
                return;
            }
            await interaction.showModal(buatModalConfession(interaction.guild.id));
            return;
        }
        const isPrivateSlash = ['confess', 'bothealth'].includes(interaction.commandName);
        await interaction.deferReply({ ephemeral: isPrivateSlash });
        const route = interaction.commandName === 'join-vc'
            ? 'join vc'
            : interaction.commandName === 'leave-vc'
                ? 'leave vc'
                : interaction.commandName;
        const content = `ltn ${route}${input ? ` ${input}` : ''}`;
        const member = await interaction.guild.members.fetch(interaction.user.id);
        const attachments = new Collection();
        if (slashPhoto) attachments.set(slashPhoto.id || 'slash-photo', slashPhoto);
        const message = {
            id: interaction.id,
            author: interaction.user,
            channel: interaction.channel,
            guild: interaction.guild,
            member,
            content,
            attachments,
            slashColor,
            mentions: buatMentionsSlash(interaction.guild, content),
            isSlashCommand: true,
            reply: options => interaction.editReply(options)
        };
        await prosesPesan(message);
    } catch (error) {
        if (!apakahErrorInteraksiKedaluwarsa(error)) {
            console.error(`Gagal menjalankan slash command /${interaction.commandName}:`, error);
        }
        await balasInteraksiAman(interaction, {
            content: '⚠️ Terjadi kesalahan saat menjalankan command. Silakan coba lagi atau hubungi admin bot.',
            ephemeral: true
        });
    }
}

client.on('interactionCreate', async interaction => {
    try {
        if (interaction.isChatInputCommand()) {
            await jalankanSlashCommand(interaction);
            return;
        }
        if (interaction.isButton() && interaction.customId.startsWith('music:')) {
            await prosesTombolMusik(interaction);
            return;
        }
        if (interaction.isModalSubmit() && interaction.customId.startsWith('music-volume:')) {
            await prosesModalVolumeMusik(interaction);
            return;
        }
        if (interaction.isStringSelectMenu() && interaction.customId.startsWith('music-fav-play:')) {
            if (!interaction.guild) {
                await interaction.reply({ content: '❌ Fitur musik hanya tersedia di server.', ephemeral: true });
                return;
            }
            const [, targetGuildId, targetUserId] = interaction.customId.split(':');
            if (targetGuildId !== interaction.guild.id || interaction.user.id !== targetUserId) {
                await interaction.reply({ content: '⚠️ Menu favorit ini milik pengguna lain.', ephemeral: true });
                return;
            }
            const voiceChannel = interaction.member?.voice?.channel;
            if (!voiceChannel || voiceChannel.type !== ChannelType.GuildVoice) {
                await interaction.reply({ content: '🔊 Masuk ke voice channel terlebih dahulu untuk memutar lagu favorit.', ephemeral: true });
                return;
            }
            const serverData = ambilDataServer(interaction.guild.id);
            const pemain = ambilDataPemain(serverData, interaction.user.id, interaction.guild.id);
            const idx = Number(interaction.values[0]);
            const favTrack = Number.isInteger(idx) ? pemain.favoriteTracks?.[idx] : null;
            if (!favTrack) {
                await interaction.reply({ content: '⚠️ Lagu favorit tidak ditemukan.', ephemeral: true });
                return;
            }
            const state = ambilStateMusik(interaction.guild.id);
            if (state.queue.length >= MAX_MUSIC_QUEUE) {
                await interaction.reply({ content: `⚠️ Antrean penuh (maksimal ${MAX_MUSIC_QUEUE} lagu).`, ephemeral: true });
                return;
            }
            await interaction.deferReply({ ephemeral: true });
            try {
                await hubungkanPemutarMusik(state, { guild: interaction.guild }, voiceChannel);
                batalkanIdleMusik(state);
                if (!state.textChannel) state.textChannel = interaction.channel;
                state.queue.push({ ...favTrack, requestedBy: interaction.user.id });
                void mulaiTrackBerikutnya(state);
                await interaction.editReply(`🎵 **${amanUntukTeksDiscord(favTrack.title)}** dari favorit ditambahkan ke antrean!`);
            } catch (error) {
                await interaction.editReply(`❌ ${error.message || 'Gagal memutar lagu favorit.'}`);
            }
            return;
        }
    if (!interaction.isButton() && !interaction.isModalSubmit() && !interaction.isStringSelectMenu() && !interaction.isUserSelectMenu() && !interaction.isRoleSelectMenu()) return;
    const guild = interaction.guild;
    const customId = interaction.customId;

    // ==========================================
    // INTERAKSI WORK, RANK CARD, LEVEL ROLE & GIVEAWAY
    // ==========================================
    if (customId.startsWith('work:')) {
        if (!guild) {
            await interaction.reply({ content: '❌ Shift kerja hanya berlaku di dalam server Discord.', ephemeral: true });
            return;
        }
        const [, action, shiftId, idxRaw] = customId.split(':');
        if (interaction.isButton() && action === 'ans') {
            const shift = activeWorkShifts.get(shiftId);
            if (!shift || shift.resolved) {
                await interaction.reply({ content: '⏱️ Shift kerja ini sudah selesai atau kedaluwarsa.', ephemeral: true });
                return;
            }
            if (interaction.user.id !== shift.userId) {
                await interaction.reply({ content: '⚠️ Tombol shift ini hanya untuk pekerja yang memulainya.', ephemeral: true });
                return;
            }
            const choiceIdx = Number(idxRaw);
            const chosenOption = shift.options[choiceIdx];
            if (!chosenOption) {
                await interaction.reply({ content: '❌ Pilihan tidak valid.', ephemeral: true });
                return;
            }

            shift.resolved = true;
            if (shift.timeout) clearTimeout(shift.timeout);
            activeWorkShifts.delete(shiftId);

            const serverData = ambilDataServer(guild.id);
            const pemain = ambilDataPemain(serverData, shift.userId, guild.id);
            const uangData = economyData.servers[guild.id];
            const member = interaction.member || await guild.members.fetch(shift.userId).catch(() => null);

            const baseSalary = chosenOption.correct ? (10000 + Math.floor(Math.random() * 5001)) : 10000;
            const bonus = chosenOption.correct ? (1500 + Math.floor(Math.random() * 3501)) : 0;
            const totalPay = baseSalary + bonus;
            const bonusXp = chosenOption.correct ? 20 : 5;

            tambahSaldo(uangData, shift.userId, totalPay);
            pemain.stats.works = (pemain.stats.works || 0) + 1;
            catatProgresQuest(pemain, 'work', 1);
            simpanRiwayat(pemain, 'work', totalPay, `${shift.jobTitle}${chosenOption.correct ? ' (Sukses)' : ' (Upah dasar)'}`);
            simpanUang();
            simpanOwoState();

            const nextWorkUnix = Math.ceil((pemain.lastWork + COOLDOWN_WORK) / 1000);
            const xpChannel = shift.xpChannelId ? guild.channels.cache.get(shift.xpChannelId) : interaction.channel;
            const xpRes = await tambahXpPemain(member, pemain, bonusXp, xpChannel);
            const roleBonusText = xpRes.newRoles?.length
                ? `\n🎖️ Level naik & membuka role: ${xpRes.newRoles.map(r => `${r}`).join(', ')}`
                : xpRes.naikLevel
                    ? `\n🎉 Level naik ke **Level ${pemain.level}**!`
                    : '';

            const resultText = chosenOption.correct
                ? `✅ **Kerja Bagus!** Tugas diselesaikan dengan tepat (**${chosenOption.label}**).\n` +
                  `💵 Gaji: **${formatUang(baseSalary)}** + Bonus: **${formatUang(bonus)}** = **+${formatUang(totalPay)} koin**\n` +
                  `⭐ Bonus EXP: **+${bonusXp} EXP**${roleBonusText}\n` +
                  `💰 Saldo saat ini: **${tampilkanSaldo(shift.userId, uangData[shift.userId])}**\n` +
                  `⏳ Shift berikutnya tersedia <t:${nextWorkUnix}:R>.`
                : `😅 **Kurang Tepat!** Pilihan yang benar adalah **${shift.correctText}**.\n` +
                  `💵 Upah dasar shift: **+${formatUang(totalPay)} koin** • ⭐ **+${bonusXp} EXP**${roleBonusText}\n` +
                  `💰 Saldo saat ini: **${tampilkanSaldo(shift.userId, uangData[shift.userId])}**\n` +
                  `⏳ Shift berikutnya tersedia <t:${nextWorkUnix}:R>.`;

            const resultEmbed = buatEmbedShiftWork(
                member,
                shift,
                resultText,
                chosenOption.correct ? SUCCESS_COLOR : '#f59e0b'
            );
            await interaction.update({
                embeds: [resultEmbed],
                components: buatTombolShiftWork(shiftId, shift.options, true, choiceIdx)
            });
            return;
        }
    }

    if (customId.startsWith('shop:') || customId.startsWith('inv:') || customId.startsWith('quest:')) {
        if (!guild) {
            await interaction.reply({ content: '❌ Fitur ini hanya berlaku di dalam server Discord.', ephemeral: true });
            return;
        }
        const parts = customId.split(':');
        const prefixJenis = parts[0];
        const aksi = parts[1];
        const targetGuildId = prefixJenis === 'inv' && aksi === 'use' ? parts[3] : parts[2];
        const pemilikId = prefixJenis === 'inv' && aksi === 'use' ? parts[4] : parts[3];
        if (targetGuildId !== guild.id) {
            await interaction.reply({ content: '❌ Panel ini tidak berasal dari server ini.', ephemeral: true });
            return;
        }
        if (pemilikId && interaction.user.id !== pemilikId) {
            await interaction.reply({
                content: `Panel ini dibuka oleh orang lain. Jalankan \`ltn ${prefixJenis}\` untuk membuka milikmu.`,
                ephemeral: true
            });
            return;
        }
        const serverData = ambilDataServer(guild.id);
        const pemain = ambilDataPemain(serverData, interaction.user.id, guild.id);
        const uangData = economyData.servers[guild.id];

        if (prefixJenis === 'shop') {
            if (aksi === 'inv') {
                await interaction.reply({
                    ...buatPayloadInventory(guild.id, interaction.user.id, pemain),
                    ephemeral: true
                });
                return;
            }
            if (interaction.isStringSelectMenu() && aksi === 'buy') {
                const idItem = interaction.values[0];
                const item = ITEM_TOKO[idItem];
                if (!item) {
                    await interaction.reply({ content: '⚠️ Item tidak tersedia.', ephemeral: true });
                    return;
                }
                if (!cukupSaldo(uangData, interaction.user.id, item.harga)) {
                    await interaction.update(buatPayloadToko(guild.id, interaction.user.id, serverData, pemain, uangData, `❌ Koin tidak cukup untuk membeli **${item.nama}** (${formatUang(item.harga)} koin).`));
                    return;
                }
                kurangiSaldo(uangData, interaction.user.id, item.harga);
                pemain.inventory[idItem] = (pemain.inventory[idItem] || 0) + 1;
                simpanRiwayat(pemain, 'pembelian', -item.harga, `${item.nama} ×1`);
                simpanUang();
                simpanOwoState();
                await interaction.update(buatPayloadToko(guild.id, interaction.user.id, serverData, pemain, uangData, `✅ Berhasil membeli **${item.emoji} ${item.nama}** seharga **${formatUang(item.harga)} koin**!`));
                return;
            }
        }

        if (prefixJenis === 'inv') {
            if (aksi === 'refresh') {
                await interaction.update(buatPayloadInventory(guild.id, interaction.user.id, pemain));
                return;
            }
            if (aksi === 'use') {
                const idItem = parts[2];
                const res = pakaiItemInventory({
                    serverData,
                    pemain,
                    uangData,
                    userId: interaction.user.id,
                    idItem
                });
                await interaction.update(buatPayloadInventory(guild.id, interaction.user.id, pemain, res.message));
                return;
            }
        }

        if (prefixJenis === 'quest') {
            if (aksi === 'refresh') {
                await interaction.update(buatPayloadQuest(guild.id, interaction.user.id, pemain));
                return;
            }
            if (aksi === 'claim') {
                const quest = ambilQuestHarian(pemain);
                let totalCoins = 0;
                let totalXp = 0;
                const claimedNames = [];
                let allDone = true;

                for (const def of DAILY_QUEST_DEFS) {
                    const prog = Math.min(def.target, Number(quest.progress[def.id] || 0));
                    if (prog < def.target) {
                        allDone = false;
                        continue;
                    }
                    if (!quest.claimed[def.id]) {
                        quest.claimed[def.id] = true;
                        totalCoins += def.coinReward;
                        totalXp += def.xpReward;
                        claimedNames.push(def.nama);
                    }
                }
                if (allDone && !quest.bonusClaimed) {
                    quest.bonusClaimed = true;
                    totalCoins += QUEST_ALL_BONUS_COINS;
                    totalXp += QUEST_ALL_BONUS_XP;
                    claimedNames.push('Bonus Semua Misi');
                }
                if (claimedNames.length === 0) {
                    await interaction.update(buatPayloadQuest(guild.id, interaction.user.id, pemain, 'ℹ️ Belum ada hadiah misi baru yang siap diklaim.'));
                    return;
                }
                tambahSaldo(uangData, interaction.user.id, totalCoins);
                simpanRiwayat(pemain, 'quest harian', totalCoins, claimedNames.join(', '));
                simpanUang();
                simpanOwoState();
                const member = interaction.member || await guild.members.fetch(interaction.user.id).catch(() => null);
                const xpRes = await tambahXpPemain(member, pemain, totalXp, interaction.channel);
                const levelNote = xpRes.naikLevel ? ` • 🎉 Naik ke **Level ${pemain.level}**!` : '';
                await interaction.update(buatPayloadQuest(
                    guild.id,
                    interaction.user.id,
                    pemain,
                    `🎉 Klaim sukses (**${claimedNames.join(', ')}**): **+${formatUang(totalCoins)} koin** & **+${totalXp} EXP**${levelNote}`
                ));
                return;
            }
        }
    }

    if (customId.startsWith('rank:')) {
        if (!guild) {
            await interaction.reply({ content: '❌ Fitur ini hanya berlaku di dalam server Discord.', ephemeral: true });
            return;
        }
        const [, action, targetGuildId, pageRaw] = customId.split(':');
        if (targetGuildId !== guild.id) {
            await interaction.reply({ content: '❌ Panel rank ini tidak berasal dari server ini.', ephemeral: true });
            return;
        }
        const serverData = ambilDataServer(guild.id);
        if (interaction.isButton() && action === 'lb') {
            const requestedPage = Number(pageRaw) || 0;
            const { embed, totalPages, safePage } = buatEmbedLeaderboardLevel(guild, serverData, requestedPage);
            const payload = {
                embeds: [embed],
                components: buatKomponenLeaderboardLevel(guild.id, safePage, totalPages)
            };
            if (interaction.message?.author?.id === client.user.id && interaction.message.embeds?.[0]?.title?.startsWith('🏆 Leaderboard Level')) {
                await interaction.update(payload);
            } else {
                await interaction.reply({ ...payload, ephemeral: true });
            }
            return;
        }
        if (interaction.isButton() && action === 'rewards') {
            await interaction.reply({
                embeds: [buatEmbedDaftarLevelRole(guild, serverData)],
                ephemeral: true
            });
            return;
        }
        if (interaction.isButton() && action === 'themes') {
            const pemain = ambilDataPemain(serverData, interaction.user.id, guild.id);
            const uangData = economyData.servers[guild.id];
            await interaction.reply({
                ...buatPayloadTokoTema(guild.id, interaction.user.id, pemain, uangData),
                ephemeral: true
            });
            return;
        }
        if (interaction.isStringSelectMenu() && action === 'select-theme') {
            if (pageRaw && interaction.user.id !== pageRaw) {
                await interaction.reply({ content: 'Panel tema ini milik pengguna lain.', ephemeral: true });
                return;
            }
            const themeId = interaction.values[0];
            const tema = RANK_THEMES[themeId];
            if (!tema) {
                await interaction.reply({ content: '⚠️ Tema tidak ditemukan.', ephemeral: true });
                return;
            }
            const pemain = ambilDataPemain(serverData, interaction.user.id, guild.id);
            const uangData = economyData.servers[guild.id];
            const unlocked = Array.isArray(pemain.unlockedThemes) ? pemain.unlockedThemes : ['pink'];
            let note = '';
            if (!unlocked.includes(themeId)) {
                if (!cukupSaldo(uangData, interaction.user.id, tema.price)) {
                    await interaction.update(buatPayloadTokoTema(guild.id, interaction.user.id, pemain, uangData, `❌ Koin tidak cukup untuk membeli tema **${tema.name}** (${formatUang(tema.price)} koin).`));
                    return;
                }
                kurangiSaldo(uangData, interaction.user.id, tema.price);
                unlocked.push(themeId);
                pemain.unlockedThemes = unlocked;
                simpanRiwayat(pemain, 'tema rank card', -tema.price, tema.name);
                simpanUang();
                note = `🎉 Membeli & memasang tema **${tema.emoji} ${tema.name}** seharga **${formatUang(tema.price)} koin**!`;
            } else {
                note = `✅ Tema Rank Card diubah ke **${tema.emoji} ${tema.name}**! Jalankan \`/rank\` untuk melihat hasilnya.`;
            }
            pemain.rankTheme = themeId;
            simpanOwoState();
            await interaction.update(buatPayloadTokoTema(guild.id, interaction.user.id, pemain, uangData, note));
            return;
        }
    }

    if (customId.startsWith('levelrole:')) {
        if (!guild) {
            await interaction.reply({ content: '❌ Pengaturan Level Role hanya berlaku di server.', ephemeral: true });
            return;
        }
        if (!interaction.member?.permissions?.has(PermissionsBitField.Flags.ManageGuild)) {
            await interaction.reply({ content: '❌ Hanya admin dengan izin **Manage Server** yang dapat mengubah Level Role Reward.', ephemeral: true });
            return;
        }
        const [, action, targetGuildId, extra] = customId.split(':');
        if (targetGuildId !== guild.id) {
            await interaction.reply({ content: '❌ Panel ini tidak berasal dari server ini.', ephemeral: true });
            return;
        }
        const serverData = ambilDataServer(guild.id);
        if (interaction.isRoleSelectMenu() && action === 'pick') {
            const roleId = interaction.values[0];
            const role = guild.roles.cache.get(roleId);
            if (!role || role.managed || role.id === guild.roles.everyone.id) {
                await interaction.reply({ content: '❌ Role sistem atau `@everyone` tidak dapat dipilih sebagai Level Role Reward.', ephemeral: true });
                return;
            }
            const modal = new ModalBuilder()
                .setCustomId(`levelrole:set-modal:${guild.id}:${role.id}`)
                .setTitle(`Reward Role: ${role.name}`.slice(0, 45))
                .addComponents(new ActionRowBuilder().addComponents(
                    new TextInputBuilder()
                        .setCustomId('level')
                        .setLabel('Level target (angka 1 sampai 500)')
                        .setPlaceholder('Contoh: 5')
                        .setStyle(TextInputStyle.Short)
                        .setRequired(true)
                        .setMaxLength(3)
                ));
            await interaction.showModal(modal);
            return;
        }
        if (interaction.isModalSubmit() && action === 'set-modal') {
            const levelNum = Number(interaction.fields.getTextInputValue('level').trim());
            const roleId = extra;
            if (!Number.isInteger(levelNum) || levelNum < 1 || levelNum > 500) {
                await interaction.reply({ content: '⚠️ Masukkan angka level yang valid antara `1` sampai `500`.', ephemeral: true });
                return;
            }
            const role = guild.roles.cache.get(roleId) || await guild.roles.fetch(roleId).catch(() => null);
            if (!role) {
                await interaction.reply({ content: '❌ Role tidak ditemukan.', ephemeral: true });
                return;
            }
            serverData.settings.levelRoles[String(levelNum)] = role.id;
            simpanOwoState();
            if (interaction.message?.editable) {
                await interaction.message.edit({
                    embeds: [buatEmbedDaftarLevelRole(guild, serverData)],
                    components: buatKomponenPanelLevelRole(guild.id, serverData)
                }).catch(() => null);
            }
            await interaction.reply({ content: `✅ Role ${role} diatur sebagai reward **Level ${levelNum}**!`, ephemeral: true });
            return;
        }
        if (interaction.isStringSelectMenu() && action === 'remove') {
            const levelKey = interaction.values[0];
            delete serverData.settings.levelRoles[levelKey];
            simpanOwoState();
            await interaction.update({
                embeds: [buatEmbedDaftarLevelRole(guild, serverData)],
                components: buatKomponenPanelLevelRole(guild.id, serverData)
            });
            return;
        }
    }

    if (customId.startsWith('giveaway:')) {
        if (!guild) {
            await interaction.reply({ content: '❌ Giveaway hanya berlaku di dalam server Discord.', ephemeral: true });
            return;
        }
        const [, action, targetGuildId, targetId] = customId.split(':');
        if (targetGuildId !== guild.id) {
            await interaction.reply({ content: '❌ Giveaway ini tidak berasal dari server ini.', ephemeral: true });
            return;
        }
        const serverData = ambilDataServer(guild.id);

        if (interaction.isButton() && action === 'open-modal') {
            if (!interaction.member?.permissions?.has(PermissionsBitField.Flags.ManageGuild)) {
                await interaction.reply({ content: '❌ Hanya admin (**Manage Server**) yang dapat membuat giveaway.', ephemeral: true });
                return;
            }
            await interaction.showModal(buatModalGiveaway(guild.id, targetId || interaction.channel.id));
            return;
        }

        if (interaction.isModalSubmit() && action === 'create-modal') {
            await interaction.deferReply({ ephemeral: true });
            const durationText = interaction.fields.getTextInputValue('duration').trim();
            const winnerCountRaw = interaction.fields.getTextInputValue('winners').trim();
            const prize = interaction.fields.getTextInputValue('prize').trim();
            const description = interaction.fields.getTextInputValue('description').trim();
            const channel = await guild.channels.fetch(targetId || interaction.channel.id).catch(() => interaction.channel);
            const created = await buatDanKirimGiveaway({
                guild,
                channel,
                hostId: interaction.user.id,
                durationText,
                winnerCountRaw,
                prize,
                description
            });
            if (!created.ok) {
                await interaction.editReply(`❌ ${created.error}`);
                return;
            }
            await interaction.editReply(`✅ Giveaway **${created.giveaway.prize}** berhasil diposting di ${channel}! (ID: \`${created.giveaway.id}\`)`);
            return;
        }

        if (interaction.isButton() && action === 'manage') {
            if (!interaction.member?.permissions?.has(PermissionsBitField.Flags.ManageGuild)) {
                await interaction.reply({ content: '❌ Hanya admin (**Manage Server**) yang dapat mengelola giveaway.', ephemeral: true });
                return;
            }
            const recent = Object.values(serverData.giveaways || {})
                .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
                .slice(0, 20);
            if (!recent.length) {
                await interaction.reply({ content: '🎁 Belum ada giveaway di server ini.', ephemeral: true });
                return;
            }
            const select = new StringSelectMenuBuilder()
                .setCustomId(`giveaway:manage-pick:${guild.id}`)
                .setPlaceholder('Pilih giveaway untuk diakhiri atau di-reroll...')
                .addOptions(...recent.map(g => ({
                    label: `${g.ended ? '[Selesai]' : '[Aktif]'} ${g.prize}`.slice(0, 100),
                    value: g.id,
                    description: `${g.entrants.length} peserta • ID ${g.id}`.slice(0, 100),
                    emoji: g.ended ? '🎲' : '⏹️'
                })));
            await interaction.reply({
                content: '📋 Pilih giveaway di bawah untuk **Mengakhiri** (jika masih aktif) atau **Reroll Pemenang** (jika sudah selesai):',
                components: [new ActionRowBuilder().addComponents(select)],
                ephemeral: true
            });
            return;
        }

        if (interaction.isStringSelectMenu() && action === 'manage-pick') {
            if (!interaction.member?.permissions?.has(PermissionsBitField.Flags.ManageGuild)) {
                await interaction.reply({ content: '❌ Hanya admin (**Manage Server**) yang dapat mengelola giveaway.', ephemeral: true });
                return;
            }
            const giveawayId = interaction.values[0];
            const giveaway = serverData.giveaways[giveawayId];
            if (!giveaway) {
                await interaction.reply({ content: '❌ Giveaway tidak ditemukan.', ephemeral: true });
                return;
            }
            if (!giveaway.ended) {
                const res = await selesaikanGiveaway(guild.id, giveawayId);
                await interaction.reply({
                    content: res.ok ? `✅ Giveaway **${res.giveaway.prize}** diakhiri sekarang.` : `❌ ${res.error}`,
                    ephemeral: true
                });
            } else {
                const res = await rerollGiveaway(guild.id, giveawayId);
                await interaction.reply({
                    content: res.ok ? `🎲 Reroll pemenang berhasil untuk **${res.giveaway.prize}**!` : `❌ ${res.error}`,
                    ephemeral: true
                });
            }
            return;
        }

        if (interaction.isButton() && action === 'join') {
            const giveaway = serverData.giveaways[targetId];
            if (!giveaway) {
                await interaction.reply({ content: '❌ Data giveaway tidak ditemukan.', ephemeral: true });
                return;
            }
            if (giveaway.ended || giveaway.endsAt <= Date.now()) {
                if (!giveaway.ended) void selesaikanGiveaway(guild.id, targetId);
                await interaction.reply({ content: '⚠️ Giveaway ini sudah berakhir.', ephemeral: true });
                return;
            }
            if (!Array.isArray(giveaway.entrants)) giveaway.entrants = [];
            const alreadyJoined = giveaway.entrants.includes(interaction.user.id);
            if (alreadyJoined) {
                giveaway.entrants = giveaway.entrants.filter(id => id !== interaction.user.id);
            } else {
                giveaway.entrants.push(interaction.user.id);
            }
            simpanOwoState();
            await interaction.message.edit({
                embeds: [buatEmbedGiveaway(giveaway)],
                components: buatKomponenGiveaway(giveaway)
            }).catch(() => null);
            await interaction.reply({
                content: alreadyJoined
                    ? `👋 Kamu batal mengikuti giveaway **${giveaway.prize}**.`
                    : `🎉 Kamu berhasil ikut giveaway **${giveaway.prize}**! Total peserta: **${giveaway.entrants.length}**.`,
                ephemeral: true
            });
            return;
        }

        if (interaction.isButton() && (action === 'end' || action === 'reroll')) {
            const giveaway = serverData.giveaways[targetId];
            if (!giveaway) {
                await interaction.reply({ content: '❌ Data giveaway tidak ditemukan.', ephemeral: true });
                return;
            }
            const isHostOrAdmin = interaction.user.id === giveaway.hostId ||
                interaction.member?.permissions?.has(PermissionsBitField.Flags.ManageGuild);
            if (!isHostOrAdmin) {
                await interaction.reply({ content: '❌ Hanya host giveaway atau admin (**Manage Server**) yang dapat menekan tombol ini.', ephemeral: true });
                return;
            }
            const res = action === 'end'
                ? await selesaikanGiveaway(guild.id, targetId)
                : await rerollGiveaway(guild.id, targetId);
            await interaction.reply({
                content: res.ok
                    ? (action === 'end' ? `✅ Giveaway **${res.giveaway.prize}** berhasil diakhiri.` : `🎲 Reroll pemenang berhasil untuk **${res.giveaway.prize}**!`)
                    : `❌ ${res.error}`,
                ephemeral: true
            });
            return;
        }
    }

    if (customId.startsWith('confess:')) {
        if (!guild) {
            await interaction.reply({ content: '❌ Confessions can only be used inside a Discord server.', ephemeral: true });
            return;
        }
        const [, action, targetGuildId, entryIdRaw, optionIndexRaw] = customId.split(':');
        if (targetGuildId !== guild.id) {
            await interaction.reply({ content: '❌ This confession panel does not belong to this server.', ephemeral: true });
            return;
        }
        const serverData = ambilDataServer(guild.id);

        if (interaction.isButton() && action === 'open') {
            if (!serverData.confessions.channelId) {
                await interaction.reply({ content: '❌ Anonymous confessions are currently disabled on this server.', ephemeral: true });
                return;
            }
            await interaction.showModal(buatModalConfession(guild.id));
            return;
        }

        if (interaction.isButton() && action === 'poll') {
            if (!serverData.confessions.channelId) {
                await interaction.reply({ content: '❌ Anonymous confessions are currently disabled on this server.', ephemeral: true });
                return;
            }
            await interaction.showModal(buatModalPollConfession(guild.id));
            return;
        }

        if (interaction.isButton() && action === 'reply') {
            if (!entryIdRaw || !serverData.confessions.entries[entryIdRaw]) {
                await interaction.reply({ content: '❌ This confession or poll could not be found.', ephemeral: true });
                return;
            }
            await interaction.showModal(buatModalReplyConfession(guild.id, entryIdRaw));
            return;
        }

        if (interaction.isButton() && action === 'vote') {
            const entry = entryIdRaw ? serverData.confessions.entries[entryIdRaw] : null;
            const optionIndex = Number(optionIndexRaw);
            if (!entry || entry.type !== 'poll' || !entry.poll ||
                !Number.isInteger(optionIndex) || optionIndex < 0 || optionIndex >= entry.poll.options.length) {
                await interaction.reply({ content: '❌ This poll is no longer available.', ephemeral: true });
                return;
            }
            if (!entry.poll.votes || typeof entry.poll.votes !== 'object' || Array.isArray(entry.poll.votes)) {
                entry.poll.votes = {};
            }
            const voterHash = buatVoterHash(guild.id, entryIdRaw, interaction.user.id);
            const previousChoice = entry.poll.votes[voterHash];
            let statusText;
            if (previousChoice === optionIndex) {
                delete entry.poll.votes[voterHash];
                statusText = '🗳️ Your anonymous vote was removed.';
            } else {
                entry.poll.votes[voterHash] = optionIndex;
                statusText = `🗳️ Your anonymous vote for **${entry.poll.options[optionIndex]}** has been recorded.`;
            }
            simpanOwoState();
            try {
                await interaction.message.edit({
                    embeds: [buatEmbedPollConfession(entryIdRaw, entry.poll)],
                    components: buatKomponenPollConfession(guild.id, entryIdRaw, entry.poll)
                });
            } catch (error) {
                console.error(`Gagal memperbarui poll anonim #${entryIdRaw}:`, error);
            }
            await interaction.reply({ content: statusText, ephemeral: true });
            return;
        }

        if (interaction.isModalSubmit() && action === 'modal') {
            await interaction.deferReply({ ephemeral: true });
            const text = ambilNilaiTextModal(interaction.fields, 'content');
            const colorResult = selesaikanWarnaConfession({
                presetValue: ambilNilaiSelectModal(interaction.fields, 'color_preset'),
                customHex: ambilNilaiTextModal(interaction.fields, 'color_hex')
            });
            if (!colorResult.ok) {
                await interaction.editReply(`❌ ${colorResult.error}`);
                return;
            }
            const attachment = ambilFotoUploadModal(interaction.fields, 'photo');
            const result = await kirimConfessionAnonim({
                guild,
                user: interaction.user,
                text,
                color: colorResult.color,
                attachment
            });
            if (!result.ok) {
                await interaction.editReply(`❌ ${result.error}`);
                return;
            }
            await interaction.editReply(`✅ Your anonymous confession (**#${result.entryNumber}**) has been posted in ${result.channel}!`);
            return;
        }

        if (interaction.isModalSubmit() && action === 'poll-modal') {
            await interaction.deferReply({ ephemeral: true });
            const question = ambilNilaiTextModal(interaction.fields, 'question');
            const optionsRaw = ambilNilaiTextModal(interaction.fields, 'options');
            const options = optionsRaw
                .split(/\r?\n/)
                .map(line => line.trim())
                .filter(Boolean);
            const colorResult = selesaikanWarnaConfession({
                presetValue: ambilNilaiSelectModal(interaction.fields, 'color_preset'),
                customHex: ambilNilaiTextModal(interaction.fields, 'color_hex')
            });
            if (!colorResult.ok) {
                await interaction.editReply(`❌ ${colorResult.error}`);
                return;
            }
            const attachment = ambilFotoUploadModal(interaction.fields, 'photo');
            const result = await kirimPollAnonim({
                guild,
                user: interaction.user,
                question,
                options,
                color: colorResult.color,
                attachment
            });
            if (!result.ok) {
                await interaction.editReply(`❌ ${result.error}`);
                return;
            }
            await interaction.editReply(`✅ Your anonymous poll (**#${result.entryNumber}**) has been posted in ${result.channel}!`);
            return;
        }

        if (interaction.isModalSubmit() && action === 'reply-modal') {
            await interaction.deferReply({ ephemeral: true });
            const replyText = ambilNilaiTextModal(interaction.fields, 'reply');
            const colorResult = selesaikanWarnaConfession({
                presetValue: ambilNilaiSelectModal(interaction.fields, 'color_preset'),
                customHex: ambilNilaiTextModal(interaction.fields, 'color_hex')
            });
            if (!colorResult.ok) {
                await interaction.editReply(`❌ ${colorResult.error}`);
                return;
            }
            const attachment = ambilFotoUploadModal(interaction.fields, 'photo');
            const result = await kirimReplyThreadAnonim({
                guild,
                user: interaction.user,
                entryNumber: entryIdRaw,
                replyText,
                color: colorResult.color,
                attachment
            });
            if (!result.ok) {
                await interaction.editReply(`❌ ${result.error}`);
                return;
            }
            await interaction.editReply(`✅ Your anonymous reply (**#${entryIdRaw} • #${result.replyNumber}**) has been posted in ${result.thread}!`);
            return;
        }

        await interaction.reply({ content: '❌ Unknown confession action.', ephemeral: true });
        return;
    }
    if (interaction.isButton() && customId.startsWith('zoo:')) {
        if (!guild) {
            await interaction.reply({ content: '❌ Fitur Zoo hanya berlaku di dalam server Discord.', ephemeral: true });
            return;
        }
        const [, zooAction, targetGuildId, pemilikId] = customId.split(':');
        if (targetGuildId !== guild.id) {
            await interaction.reply({ content: '❌ Panel Zoo ini tidak berasal dari server ini.', ephemeral: true });
            return;
        }
        if (pemilikId && interaction.user.id !== pemilikId) {
            await interaction.reply({ content: 'Panel Zoo ini milik pengguna lain. Ketik `ltn zoo` untuk membuka milikmu.', ephemeral: true });
            return;
        }
        const server = ambilDataServer(guild.id);
        const pemain = ambilDataPemain(server, interaction.user.id, guild.id);
        const uangData = economyData.servers[guild.id];
        const member = interaction.member || await guild.members.fetch(interaction.user.id).catch(() => null);

        if (zooAction === 'dex') {
            await interaction.update(buatPayloadZooDex(guild.id, interaction.user.id, member, pemain));
            return;
        }
        if (zooAction === 'back') {
            await interaction.update(buatPayloadZoo(guild.id, interaction.user.id, member, pemain));
            return;
        }
        if (zooAction === 'bait') {
            const res = pakaiItemInventory({ serverData: server, pemain, uangData, userId: interaction.user.id, idItem: 'umpan' });
            await interaction.update(buatPayloadZoo(guild.id, interaction.user.id, member, pemain, res.message));
            return;
        }
        if (zooAction === 'sell-dupes' || zooAction === 'sell-all') {
            const hasil = zooAction === 'sell-all'
                ? jualZoo(pemain, uangData, interaction.user.id)
                : jualDuplikatZoo(pemain, uangData, interaction.user.id);
            const note = hasil.ok
                ? `💰 Berhasil menjual **${formatUang(hasil.hewanTerjual)} ${zooAction === 'sell-all' ? 'hewan' : 'duplikat'}** seharga **${formatUang(hasil.hasilJual)} koin**!`
                : hasil.reason === 'no_dupes'
                    ? 'ℹ️ Belum ada duplikat hewan untuk dijual.'
                    : '⚠️ Penjualan gagal diproses atau tidak ada hewan.';
            await interaction.update(buatPayloadZoo(guild.id, interaction.user.id, member, pemain, note));
            return;
        }
        if (zooAction === 'hunt') {
            const hasil = berburu(server, pemain, guild.id, interaction.user.id, uangData);
            if (!hasil.ok) {
                await interaction.update(buatPayloadZoo(guild.id, interaction.user.id, member, pemain, `⏳ Kamu bisa berburu lagi <t:${Math.ceil((Date.now() + hasil.sisaCooldown) / 1000)}:R>.`));
                return;
            }
            const xpRes = await tambahXpPemain(member, pemain, hasil.huntXp, interaction.channel);
            const tangkapan = hasil.extraHewan
                ? `**${hasil.hewan.nama}** + **${hasil.extraHewan.nama}** 🔥 **DOUBLE CATCH!**`
                : `**${hasil.hewan.nama}** (*${hasil.hewan.kelangkaan}*)`;
            const note = `🏹 Mendapat ${tangkapan} (+${xpRes.xpDiterima} EXP)${hasil.newSpecies.length ? ` • 📖 Spesies baru: **${hasil.newSpecies.join(', ')}**` : ''}${hasil.milestonesHit.length ? ` • 🏆 Milestone **${hasil.milestonesHit.map(m => m.label).join(', ')}**` : ''}`;
            await interaction.update(buatPayloadZoo(guild.id, interaction.user.id, member, pemain, note));
            return;
        }
    }

    if (interaction.isButton() && customId.startsWith('replay:')) {
        const [, game, ownerId, rawBet, pilihan = 'none'] = customId.split(':');
        if (!guild || interaction.user.id !== ownerId) {
            await interaction.reply({ content: 'Tombol permainan ini hanya dapat digunakan oleh pemain yang memulai permainan.', ephemeral: true });
            return;
        }
        if (game === 'mines') {
            const taruhan = Number(rawBet);
            await jalankanGameUI(interaction, { game, userId: ownerId, taruhan, jumlahBom: Number(pilihan) });
            return;
        }
        const server = ambilDataServer(guild.id);
        const pemain = ambilDataPemain(server, ownerId, guild.id);
        const uangData = economyData.servers[guild.id];
        const memberReplay = interaction.member || await guild.members.fetch(ownerId).catch(() => null);
        if (game === 'hunt') {
            const hasil = berburu(server, pemain, guild.id, ownerId, uangData);
            if (!hasil.ok) {
                await interaction.reply({ content: `⏳ Kamu bisa berburu lagi <t:${Math.ceil((Date.now() + hasil.sisaCooldown) / 1000)}:R>.`, ephemeral: true });
                return;
            }
            const xpRes = await tambahXpPemain(memberReplay, pemain, hasil.huntXp, interaction.channel);
            const tangkapanText = hasil.extraHewan
                ? `**${hasil.hewan.nama}** (*${hasil.hewan.kelangkaan}*) + **${hasil.extraHewan.nama}** (*${hasil.extraHewan.kelangkaan}*) 🔥 **DOUBLE CATCH!**`
                : `**${hasil.hewan.nama}**! Kelangkaan: **${hasil.hewan.kelangkaan}**`;
            const nilaiTotal = hasil.hewan.nilai + (hasil.extraHewan?.nilai || 0);
            const dexText = hasil.newSpecies.length ? `\n📖 Spesies baru terbuka di Dex: **${hasil.newSpecies.join(', ')}**!` : '';
            const msText = hasil.milestonesHit.length
                ? `\n🏆 Milestone Dex: **${hasil.milestonesHit.map(m => `${m.label} (+${formatUang(m.coins)} koin)`).join(', ')}**!`
                : '';
            await interaction.update({
                content: `🏹 Kamu berburu dan mendapatkan ${tangkapanText}.${hasil.pakaiUmpan ? ' 🪤 Umpan hoki digunakan.' : ''} Nilai jual: **${formatUang(nilaiTotal)} koin** • ⭐ **+${xpRes.xpDiterima} EXP**.${dexText}${msText}`,
                components: tombolMainLagi(ownerId, 'hunt', 0)
            });
            return;
        }
        if (!['cf', 'slot', 'gamble'].includes(game)) {
            await interaction.reply({ content: 'Jenis permainan tidak dikenal.', ephemeral: true });
            return;
        }
        const taruhan = Number(rawBet);
        const cooldownMs = COOLDOWN_MINI_GAME;
        if (!Number.isSafeInteger(taruhan) || taruhan < 1) {
            await interaction.reply({ content: 'Data taruhan tidak valid. Mulai permainan kembali dari command.', ephemeral: true });
            return;
        }
        if (!cukupSaldo(uangData, ownerId, taruhan)) {
            await interaction.reply({ content: '❌ Saldo koin kamu tidak cukup untuk mengulang taruhan ini.', ephemeral: true });
            return;
        }
        if (!Number.isSafeInteger(taruhan * (game === 'slot' ? 5 : game === 'mines' ? MINES_MAX_PAYOUT_MULTIPLIER : 2)) ||
            (game === 'slot' && (!saldoTidakTerbatas(ownerId) && !Number.isSafeInteger(uangData[ownerId] - taruhan + taruhan * 5))) ||
            (game !== 'slot' && !saldoTidakTerbatas(ownerId) && !Number.isSafeInteger(uangData[ownerId] + taruhan))) {
            await interaction.reply({ content: '⚠️ Taruhan terlalu besar untuk diproses dengan aman.', ephemeral: true });
            return;
        }
        const sisaCooldown = mulaiCooldownGame(pemain, game, cooldownMs);
        if (sisaCooldown > 0) {
            await interaction.reply({ content: teksCooldownMiniGame(ownerId, sisaCooldown), ephemeral: true });
            return;
        }

        kurangiSaldo(uangData, ownerId, taruhan);
        simpanUang();
        let sudahSettlement = false;
        const asalV2 = Boolean(interaction.message?.flags?.has(MessageFlags.IsComponentsV2));
        const kirimAwalV2 = payload => (asalV2 ? interaction.update(payload) : interaction.reply(payload));
        try {
            let payloadAkhir = null;
            if (game === 'cf') {
                await kirimAwalV2(buatPayloadCoinflipV2({ userId: ownerId, taruhan, status: 'spinning', spinStep: 0 }));
                for (const step of [1, 2]) {
                    await jeda(420);
                    await interaction.editReply(buatPayloadCoinflipV2({ userId: ownerId, taruhan, status: 'spinning', spinStep: step }));
                }
                const menang = Math.random() < 0.5;
                const infoHasil = await selesaikanHasilMiniGame({
                    member: memberReplay,
                    pemain,
                    uangData,
                    userId: ownerId,
                    game: 'cf',
                    taruhan,
                    menang,
                    payoutDasar: menang ? taruhan * 2 : 0,
                    detail: menang ? 'menang' : 'kalah',
                    notifyChannel: interaction.channel
                });
                payloadAkhir = buatPayloadCoinflipV2({
                    userId: ownerId,
                    taruhan,
                    status: menang ? 'win' : 'loss',
                    payout: infoHasil.payoutTotal,
                    streak: infoHasil.streak,
                    xp: infoHasil.xpDiterima,
                    bonusStreakKoin: infoHasil.bonusStreakKoin,
                    saldoText: tampilkanSaldo(ownerId, uangData[ownerId]),
                    actionRows: tombolMainLagi(ownerId, 'cf', taruhan)
                });
            } else if (game === 'slot') {
                const hasil = await jalankanSpinSlotV2({
                    userId: ownerId,
                    taruhan,
                    kirimAwal: payload => kirimAwalV2(payload),
                    editFrame: payload => interaction.editReply(payload)
                });
                const hadiahDasar = hitungHadiahSlot(hasil, taruhan);
                const infoHasil = await selesaikanHasilMiniGame({
                    member: memberReplay,
                    pemain,
                    uangData,
                    userId: ownerId,
                    game: 'slot',
                    taruhan,
                    menang: hadiahDasar > 0,
                    payoutDasar: hadiahDasar,
                    detail: hasil.join(' '),
                    notifyChannel: interaction.channel
                });
                const statusSlot = hadiahDasar >= taruhan * 5 ? 'jackpot' : hadiahDasar > 0 ? 'win' : 'loss';
                payloadAkhir = buatPayloadSlotV2({
                    userId: ownerId,
                    simbol: hasil,
                    taruhan,
                    status: statusSlot,
                    payout: infoHasil.payoutTotal,
                    streak: infoHasil.streak,
                    xp: infoHasil.xpDiterima,
                    bonusStreakKoin: infoHasil.bonusStreakKoin,
                    saldoText: tampilkanSaldo(ownerId, uangData[ownerId]),
                    actionRows: tombolMainLagi(ownerId, 'slot', taruhan)
                });
            } else {
                let angkaPemain = Math.floor(Math.random() * 101);
                let angkaBot = Math.floor(Math.random() * 101);
                await kirimAwalV2(buatPayloadGambleV2({ userId: ownerId, taruhan, angkaPemain, angkaBot, status: 'rolling' }));
                for (let putaran = 0; putaran < 2; putaran++) {
                    await jeda(420);
                    angkaPemain = Math.floor(Math.random() * 101);
                    angkaBot = Math.floor(Math.random() * 101);
                    await interaction.editReply(buatPayloadGambleV2({ userId: ownerId, taruhan, angkaPemain, angkaBot, status: 'rolling' }));
                }
                const menang = angkaPemain > angkaBot;
                const seri = angkaPemain === angkaBot;
                const infoHasil = await selesaikanHasilMiniGame({
                    member: memberReplay,
                    pemain,
                    uangData,
                    userId: ownerId,
                    game: 'gamble',
                    taruhan,
                    menang,
                    seri,
                    payoutDasar: menang ? taruhan * 2 : 0,
                    detail: `${angkaPemain} vs ${angkaBot}`,
                    notifyChannel: interaction.channel
                });
                payloadAkhir = buatPayloadGambleV2({
                    userId: ownerId,
                    taruhan,
                    angkaPemain,
                    angkaBot,
                    status: seri ? 'draw' : menang ? 'win' : 'loss',
                    payout: infoHasil.payoutTotal,
                    streak: infoHasil.streak,
                    xp: infoHasil.xpDiterima,
                    bonusStreakKoin: infoHasil.bonusStreakKoin,
                    saldoText: tampilkanSaldo(ownerId, uangData[ownerId]),
                    actionRows: tombolMainLagi(ownerId, 'gamble', taruhan)
                });
            }

            sudahSettlement = true;
            await interaction.editReply(payloadAkhir);
        } catch (error) {
            if (!sudahSettlement) {
                tambahSaldo(uangData, ownerId, taruhan);
                pemain.gameCooldowns[game] = 0;
                simpanUang();
                simpanOwoState();
            }
            console.error(`Gagal menjalankan replay ${game}:`, error);
            if (interaction.deferred || interaction.replied) {
                await interaction.editReply(buatPayloadMiniGameV2({
                    accentColor: V2_COLOR_ERROR,
                    headerText: sudahSettlement
                        ? '⚠️ Hasil sudah disimpan, tetapi pesan gagal diperbarui.'
                        : '⚠️ Permainan gagal diproses; taruhan telah dikembalikan.'
                })).catch(replyError => console.error('Gagal mengirim status replay:', replyError));
            } else {
                await interaction.reply({ content: 'Permainan gagal diproses.', ephemeral: true }).catch(replyError => console.error('Gagal memberi tahu pemain:', replyError));
            }
        }
        return;
    }

    if (interaction.isButton() && customId.startsWith('dashboard-open:')) {
        const [, ownerId, guildId] = customId.split(':');
        if (!guild || guildId !== guild.id || interaction.user.id !== ownerId) {
            await interaction.reply({ content: 'Dashboard ini hanya dapat dibuka oleh pemiliknya di server asal.', ephemeral: true });
            return;
        }
        try {
            const member = await guild.members.fetch(ownerId);
            await interaction.reply({
                embeds: [buatDashboardEmbed(guild.id, member)],
                components: buatKontrolDashboard(ownerId),
                ephemeral: true
            });
        } catch (error) {
            console.error('Gagal membuka dashboard pengguna:', error);
            await interaction.reply({ content: '❌ Dashboard gagal dibuka. Coba lagi sebentar.', ephemeral: true });
        }
        return;
    }

    if (interaction.isStringSelectMenu() && customId.startsWith('dashboard-page:')) {
        const [, ownerId] = customId.split(':');
        if (!guild || interaction.user.id !== ownerId) {
            await interaction.reply({ content: 'Dashboard ini hanya dapat digunakan oleh pemiliknya.', ephemeral: true });
            return;
        }
        const member = await guild.members.fetch(ownerId).catch(error => {
            console.error('Gagal mengambil anggota untuk dashboard:', error);
            return null;
        });
        if (!member) {
            await interaction.reply({ content: 'Anggota tidak ditemukan di server ini.', ephemeral: true });
            return;
        }
        const server = ambilDataServer(guild.id);
        const pemain = ambilDataPemain(server, ownerId, guild.id);
        const page = interaction.values[0];
        let embed;
        if (page === 'zoo') embed = buatZooEmbed(member, pemain);
        else if (page === 'inventory') {
            const daftar = Object.entries(pemain.inventory).filter(([, jumlah]) => Number.isSafeInteger(jumlah) && jumlah > 0);
            embed = new EmbedBuilder()
                .setColor(THEME_COLOR)
                .setAuthor({ name: `INVENTORY  •  ${member.displayName}`, iconURL: member.user.displayAvatarURL({ size: 128 }) })
                .setTitle('🎒 Perlengkapan')
                .setDescription(daftar.length
                    ? daftar.map(([id, jumlah]) => `• **${ITEM_TOKO[id]?.nama || id}** ×${formatUang(jumlah)}`).join('\n')
                    : 'Tasmu masih kosong.\n\nBuka menu **Aksi lainnya → Buka toko** untuk melihat perlengkapan yang tersedia.')
                .setFooter({ text: `${daftar.length} jenis item • gunakan menu Aksi lainnya untuk membuka toko` })
                .setTimestamp();
        } else if (page === 'history') {
            const riwayat = pemain.history.slice(-10).reverse();
            embed = new EmbedBuilder()
                .setColor(THEME_COLOR)
                .setAuthor({ name: `AKTIVITAS  •  ${member.displayName}`, iconURL: member.user.displayAvatarURL({ size: 128 }) })
                .setTitle('📜 Riwayat Terbaru')
                .setDescription(riwayat.length
                    ? riwayat.map(item => {
                        const nominal = item.amount === null
                            ? ''
                            : ` — ${item.amount > 0 ? '+' : item.amount < 0 ? '−' : ''}${formatUang(Math.abs(item.amount))} koin`;
                        return `• <t:${Math.floor(item.at / 1000)}:R> **${item.type}**${nominal}${item.detail ? ` (${item.detail})` : ''}`;
                    }).join('\n')
                    : 'Belum ada aktivitas yang tercatat.\n\nMulai klaim daily, berburu, atau bermain untuk mengisi riwayatmu.')
                .setFooter({ text: 'Menampilkan hingga 10 aktivitas terbaru' })
                .setTimestamp();
        } else if (page === 'games') {
            embed = new EmbedBuilder()
                .setColor(THEME_COLOR)
                .setAuthor({ name: `ARCADE  •  ${member.displayName}`, iconURL: member.user.displayAvatarURL({ size: 128 }) })
                .setTitle('🎮 Ruang Permainan')
                .setDescription(`Saldo tersedia: **${tampilkanSaldo(ownerId, economyData.servers[guild.id][ownerId])}**\nPilih game di menu **Pilih permainan** di bawah. Setiap ronde dimainkan privat dan taruhan dikunci sebelum dimulai.`)
                .addFields(
                    { name: '🪙 Coinflip', value: 'Lempar koin otomatis; menang mendapat 2× taruhan.', inline: true },
                    { name: '🎰 Slot', value: 'Cocokkan simbol untuk memenangkan hadiah.', inline: true },
                    { name: '🎲 Adu Angka', value: 'Dapatkan angka lebih tinggi dari lawan.', inline: true },
                    { name: '💎 Mines', value: 'Atur jumlah bom, cari berlian, lalu cash out sebelum terkena bom.', inline: true },
                    { name: '💼 Work (Shift)', value: 'Selesaikan tugas singkat 1-klik untuk gaji koin & bonus EXP.', inline: true }
                )
                .setFooter({ text: 'Cooldown tiap game: 10 detik • Main dengan bijak' })
                .setTimestamp();
        } else embed = buatDashboardEmbed(guild.id, member);
        await interaction.update({
            embeds: [embed],
            components: page === 'games'
                ? [...buatKontrolDashboard(ownerId, page), buatMenuGame(ownerId)]
                : buatKontrolDashboard(ownerId, page)
        });
        return;
    }

    if (interaction.isStringSelectMenu() && customId.startsWith('dashboard-game:')) {
        const [, ownerId] = customId.split(':');
        if (interaction.user.id !== ownerId || !guild) {
            await interaction.reply({ content: 'Menu game ini hanya dapat digunakan oleh pemilik dashboard.', ephemeral: true });
            return;
        }
        if (interaction.values[0] === 'work') {
            const server = ambilDataServer(guild.id);
            const pemain = ambilDataPemain(server, ownerId, guild.id);
            const member = interaction.member || await guild.members.fetch(ownerId).catch(() => null);
            await mulaiShiftWork({
                guild,
                member,
                pemain,
                replyFn: payload => interaction.reply({ ...payload, ephemeral: true }),
                xpChannel: interaction.channel
            });
            return;
        }
        const modal = buatModalTaruhan(ownerId, guild.id, interaction.values[0]);
        if (!modal) {
            await interaction.reply({ content: 'Permainan tidak dikenal.', ephemeral: true });
            return;
        }
        await interaction.showModal(modal);
        return;
    }

    if (interaction.isModalSubmit() && customId.startsWith('dashboard-game-modal:')) {
        const [, guildId, ownerId, game] = customId.split(':');
        if (!guild || guild.id !== guildId || interaction.user.id !== ownerId) {
            await interaction.reply({ content: 'Form game ini tidak berlaku untuk pengguna/server ini.', ephemeral: true });
            return;
        }
        if (!['cf', 'slot', 'gamble', 'mines'].includes(game)) {
            await interaction.reply({ content: 'Jenis permainan tidak dikenal.', ephemeral: true });
            return;
        }
        ambilDataPemain(ambilDataServer(guildId), ownerId, guildId);
        const saldo = economyData.servers[guild.id][ownerId];
        const taruhan = parseJumlah(interaction.fields.getTextInputValue('bet').trim(), saldo);
        if (!taruhan) {
            await interaction.reply({ content: 'Masukkan taruhan positif yang valid atau `all`.', ephemeral: true });
            return;
        }
        const jumlahBom = game === 'mines' ? Number(interaction.fields.getTextInputValue('bombs').trim()) : 3;
        await jalankanGameUI(interaction, { game, userId: ownerId, taruhan, jumlahBom });
        return;
    }

    if (interaction.isUserSelectMenu() && customId.startsWith('dashboard-transfer-target:')) {
        const [, guildId, ownerId] = customId.split(':');
        if (!guild || guild.id !== guildId || interaction.user.id !== ownerId || interaction.values.length !== 1) {
            await interaction.reply({ content: 'Pemilih penerima ini tidak berlaku untuk pengguna/server ini.', ephemeral: true });
            return;
        }
        const targetId = interaction.values[0];
        const target = await guild.members.fetch(targetId).catch(error => {
            console.error('Gagal mencari penerima transfer dari pemilih anggota:', error);
            return null;
        });
        if (!target || target.user.bot || target.id === ownerId) {
            await interaction.reply({ content: 'Pilih anggota lain yang bukan bot sebagai penerima transfer.', ephemeral: true });
            return;
        }
        await interaction.showModal(buatModalJumlahTransfer(guildId, ownerId, targetId));
        return;
    }

    if ((interaction.isButton() && customId.startsWith('dashboard:')) ||
        (interaction.isStringSelectMenu() && customId.startsWith('dashboard-action:'))) {
        const isQuickAction = customId.startsWith('dashboard-action:');
        const [, ownerId, buttonAction] = customId.split(':');
        const action = isQuickAction ? interaction.values[0] : buttonAction;
        if (isQuickAction && !['rank', 'transfer', 'sell', 'shop', 'bait', 'refresh'].includes(action)) {
            await interaction.reply({ content: 'Aksi dashboard tidak dikenal.', ephemeral: true });
            return;
        }
        if (!guild || interaction.user.id !== ownerId) {
            await interaction.reply({ content: 'Kontrol dashboard ini hanya dapat digunakan pemiliknya.', ephemeral: true });
            return;
        }
        if (action === 'transfer') {
            await interaction.reply({
                content: 'Cari nama penerima pada kotak pemilih Discord, lalu pilih anggotanya. Setelah itu masukkan jumlah koin.',
                components: [new ActionRowBuilder().addComponents(
                    new UserSelectMenuBuilder()
                        .setCustomId(`dashboard-transfer-target:${guild.id}:${ownerId}`)
                        .setPlaceholder('Cari anggota yang menerima koin')
                        .setMinValues(1)
                        .setMaxValues(1)
                )],
                ephemeral: true
            });
            return;
        }
        if (action === 'sell') {
            const dataServer = ambilDataServer(guild.id);
            const dataPemain = ambilDataPemain(dataServer, ownerId, guild.id);
            const ringkasanJual = ringkasanZoo(dataPemain);
            if (!ringkasanJual.ok) {
                const status = ringkasanJual.reason === 'overflow'
                    ? 'Nilai zoo melewati batas aman; tidak ada hewan yang dijual.'
                    : 'Zoo kamu tidak memiliki hewan yang bisa dijual.';
                await interaction.update({
                    embeds: [new EmbedBuilder().setColor(ERROR_COLOR).setTitle('Penjualan tidak dapat dilanjutkan').setDescription(status)],
                    components: buatKontrolDashboard(ownerId)
                });
                return;
            }
            if (!saldoTidakTerbatas(ownerId) && !Number.isSafeInteger(economyData.servers[guild.id][ownerId] + ringkasanJual.totalKoin)) {
                await interaction.update({
                    embeds: [new EmbedBuilder()
                        .setColor(ERROR_COLOR)
                        .setTitle('Penjualan tidak dapat dilanjutkan')
                        .setDescription('Saldo setelah penjualan melewati batas aman; tidak ada hewan yang dijual.')],
                    components: buatKontrolDashboard(ownerId)
                });
                return;
            }
            await interaction.update({
                embeds: [new EmbedBuilder()
                    .setColor(THEME_COLOR)
                    .setTitle('🪙 Konfirmasi Penjualan Zoo')
                    .setDescription('Tinjau hasil penjualan sebelum mengonfirmasi. Hewan yang dijual tidak dapat dikembalikan.')
                    .addFields(
                        { name: 'Hewan yang dijual', value: `**${formatUang(ringkasanJual.totalHewan)}**`, inline: true },
                        { name: 'Koin yang diterima', value: `**${formatUang(ringkasanJual.totalKoin)}**`, inline: true }
                    )
                    .setFooter({ text: 'Penjualan hanya diproses setelah kamu mengonfirmasi.' })],
                components: [new ActionRowBuilder().addComponents(
                    new ButtonBuilder().setCustomId(`dashboard-sell:${ownerId}:confirm`).setLabel('Konfirmasi penjualan').setEmoji('🪙').setStyle(ButtonStyle.Danger),
                    new ButtonBuilder().setCustomId(`dashboard:${ownerId}:refresh`).setLabel('Kembali ke dashboard').setStyle(ButtonStyle.Secondary)
                )]
            });
            return;
        }
        const server = ambilDataServer(guild.id);
        const pemain = ambilDataPemain(server, ownerId, guild.id);
        const uangData = economyData.servers[guild.id];
        const member = await guild.members.fetch(ownerId).catch(error => {
            console.error('Gagal mengambil anggota untuk aksi dashboard:', error);
            return null;
        });
        if (!member) {
            await interaction.reply({ content: 'Anggota tidak ditemukan di server ini.', ephemeral: true });
            return;
        }
        if (action === 'shop') {
            const item = ITEM_TOKO.umpan;
            await interaction.update({
                embeds: [new EmbedBuilder()
                    .setColor(THEME_COLOR)
                    .setTitle('🛒 Toko Koin')
                    .setDescription(`**${item.nama}** — ${formatUang(item.harga)} koin\n${item.deskripsi}\n\nSaldo kamu: **${tampilkanSaldo(ownerId, uangData[ownerId])}**.`)],
                components: [new ActionRowBuilder().addComponents(
                    new ButtonBuilder().setCustomId(`dashboard:${ownerId}:buy`).setLabel(`Beli Umpan • ${formatUang(item.harga)} koin`).setStyle(ButtonStyle.Success),
                    new ButtonBuilder().setCustomId(`dashboard:${ownerId}:refresh`).setLabel('Kembali').setStyle(ButtonStyle.Secondary)
                ), ...buatKontrolDashboard(ownerId).slice(0, 1)]
            });
            return;
        }
        if (action === 'buy') {
            const item = ITEM_TOKO.umpan;
            if (!cukupSaldo(uangData, ownerId, item.harga)) {
                await interaction.update({
                    embeds: [buatDashboardEmbed(guild.id, member, `❌ Koin tidak cukup. Harga umpan ${formatUang(item.harga)} koin.`)],
                    components: buatKontrolDashboard(ownerId)
                });
                return;
            }
            kurangiSaldo(uangData, ownerId, item.harga);
            pemain.inventory.umpan = (pemain.inventory.umpan || 0) + 1;
            simpanRiwayat(pemain, 'pembelian', -item.harga, item.nama);
            simpanUang();
            simpanOwoState();
            await interaction.update({
                embeds: [buatDashboardEmbed(guild.id, member, `✅ Membeli **${item.nama}** seharga **${formatUang(item.harga)} koin**.`)],
                components: buatKontrolDashboard(ownerId)
            });
            return;
        }
        if (action === 'bait') {
            if ((pemain.inventory.umpan || 0) < 1) {
                await interaction.update({
                    embeds: [buatDashboardEmbed(guild.id, member, 'Kamu belum memiliki umpan. Buka toko dari dashboard untuk membelinya.')],
                    components: buatKontrolDashboard(ownerId)
                });
                return;
            }
            if (pemain.huntBoost) {
                await interaction.update({
                    embeds: [buatDashboardEmbed(guild.id, member, '🪤 Umpan sudah dipasang untuk perburuan berikutnya.')],
                    components: buatKontrolDashboard(ownerId)
                });
                return;
            }
            pemain.inventory.umpan--;
            pemain.huntBoost = true;
            simpanOwoState();
            await interaction.update({
                embeds: [buatDashboardEmbed(guild.id, member, '🪤 Umpan hoki dipasang. Peluang hewan langka meningkat pada hunt berikutnya.')],
                components: buatKontrolDashboard(ownerId)
            });
            return;
        }
        if (action === 'daily') {
            const hasil = klaimDaily(server, pemain, uangData, ownerId);
            const status = hasil.ok
                ? `🎁 Daily berhasil diklaim! **${formatUang(hasil.hadiah)} koin** • streak **${hasil.streak} hari**.`
                : `⏳ Daily belum tersedia. Coba lagi <t:${Math.ceil((Date.now() + hasil.sisaCooldown) / 1000)}:R>.`;
            await interaction.update({
                embeds: [buatDashboardEmbed(guild.id, member, status)],
                components: buatKontrolDashboard(ownerId)
            });
            return;
        }
        if (action === 'hunt') {
            const hasil = berburu(server, pemain, guild.id, ownerId, uangData);
            let status;
            if (hasil.ok) {
                const xpRes = await tambahXpPemain(member, pemain, hasil.huntXp, interaction.channel);
                const hewanInfo = hasil.extraHewan ? `${hasil.hewan.nama} + ${hasil.extraHewan.nama} 🔥` : `${hasil.hewan.nama} (${hasil.hewan.kelangkaan})`;
                status = `🏹 Mendapat **${hewanInfo}**, nilai jual ${formatUang(hasil.hewan.nilai + (hasil.extraHewan?.nilai || 0))} koin (+${xpRes.xpDiterima} EXP).${hasil.pakaiUmpan ? ' Umpan digunakan.' : ''}`;
            } else {
                status = `⏳ Berburu lagi <t:${Math.ceil((Date.now() + hasil.sisaCooldown) / 1000)}:R>.`;
            }
            await interaction.update({
                embeds: [buatDashboardEmbed(guild.id, member, status)],
                components: buatKontrolDashboard(ownerId)
            });
            return;
        }
        if (action === 'rank') {
            const { rank } = hitungPeringkatServer(server, ownerId);
            const highestReward = ambilRoleHadiahTertinggi(guild, server, pemain.level);
            try {
                const cardBuffer = await buatGambarRankCard({
                    member,
                    pemain,
                    rank,
                    saldo: uangData[ownerId] || 0,
                    highestReward
                });
                await interaction.reply({
                    files: [new AttachmentBuilder(cardBuffer, { name: 'rank-card.png' })],
                    components: [new ActionRowBuilder().addComponents(
                        new ButtonBuilder()
                            .setCustomId(`rank:lb:${guild.id}:0`)
                            .setLabel('Leaderboard Level')
                            .setEmoji('🏆')
                            .setStyle(ButtonStyle.Primary),
                        new ButtonBuilder()
                            .setCustomId(`rank:rewards:${guild.id}`)
                            .setLabel('Level Role Rewards')
                            .setEmoji('🎖️')
                            .setStyle(ButtonStyle.Secondary),
                        new ButtonBuilder()
                            .setCustomId(`rank:themes:${guild.id}`)
                            .setLabel('Tema Card')
                            .setEmoji('🎨')
                            .setStyle(ButtonStyle.Secondary)
                    )],
                    ephemeral: true
                });
            } catch (error) {
                console.error('Gagal menampilkan Rank Card dari dashboard:', error);
                await interaction.reply({ content: '❌ Gagal membuat Rank Card.', ephemeral: true });
            }
            return;
        }
        if (action === 'work') {
            await mulaiShiftWork({
                guild,
                member,
                pemain,
                replyFn: payload => interaction.reply({ ...payload, ephemeral: true }),
                xpChannel: interaction.channel
            });
            return;
        }
        if (action === 'zoo') {
            await interaction.update({ embeds: [buatZooEmbed(member, pemain)], components: buatKontrolDashboard(ownerId, 'zoo') });
            return;
        }
        if (action === 'refresh') {
            await interaction.update({ embeds: [buatDashboardEmbed(guild.id, member)], components: buatKontrolDashboard(ownerId) });
            return;
        }
    }

    if (interaction.isButton() && customId.startsWith('dashboard-sell:')) {
        const [, ownerId, aksi] = customId.split(':');
        if (!guild || interaction.user.id !== ownerId || aksi !== 'confirm') {
            await interaction.reply({ content: 'Aksi ini hanya dapat digunakan pemilik dashboard.', ephemeral: true });
            return;
        }
        const server = ambilDataServer(guild.id);
        const pemain = ambilDataPemain(server, ownerId, guild.id);
        const member = await guild.members.fetch(ownerId).catch(error => {
            console.error('Gagal mengambil anggota untuk penjualan zoo:', error);
            return null;
        });
        if (!member) {
            await interaction.reply({ content: 'Anggota tidak ditemukan di server ini.', ephemeral: true });
            return;
        }
        const hasil = jualZoo(pemain, economyData.servers[guild.id], ownerId);
        const status = hasil.ok
            ? `💰 Terjual **${formatUang(hasil.hewanTerjual)} hewan** seharga **${formatUang(hasil.hasilJual)} koin**.`
            : hasil.reason === 'saldo_limit'
                ? '⚠️ Saldo setelah penjualan melewati batas aman; tidak ada hewan yang dijual.'
                : hasil.reason === 'overflow'
                    ? '⚠️ Nilai zoo melewati batas aman; tidak ada hewan yang dijual.'
                    : 'Zoo kamu tidak memiliki hewan yang bisa dijual.';
        await interaction.update({
            embeds: [buatDashboardEmbed(guild.id, member, status)],
            components: buatKontrolDashboard(ownerId)
        });
        return;
    }

    if (interaction.isModalSubmit() && (customId.startsWith('dashboard-transfer:') || customId.startsWith('dashboard-transfer-modal:'))) {
        const isPickerFlow = customId.startsWith('dashboard-transfer-modal:');
        const [, guildId, ownerId, selectedTargetId] = customId.split(':');
        if (!guild || guild.id !== guildId || interaction.user.id !== ownerId) {
            await interaction.reply({ content: 'Form transfer ini tidak berlaku untuk pengguna/server ini.', ephemeral: true });
            return;
        }
        const targetId = isPickerFlow
            ? selectedTargetId
            : (() => {
                const targetText = interaction.fields.getTextInputValue('target').trim();
                return targetText.match(/^<@!?(\d{17,20})>$/)?.[1] || (/^\d{17,20}$/.test(targetText) ? targetText : null);
            })();
        const server = ambilDataServer(guild.id);
        const saldo = economyData.servers[guild.id][ownerId];
        const jumlah = parseJumlah(interaction.fields.getTextInputValue('amount').trim(), saldo);
        if (!targetId || targetId === ownerId || !jumlah) {
            await interaction.reply({ content: 'Penerima atau jumlah tidak valid. Jumlah harus positif, memakai format titik ribuan, atau `all`.', ephemeral: true });
            return;
        }
        const target = await guild.members.fetch(targetId).catch(() => null);
        if (!target || target.user.bot || !cukupSaldo(economyData.servers[guild.id], ownerId, jumlah)) {
            await interaction.reply({ content: 'Penerima tidak valid, merupakan bot, atau saldo koin tidak cukup.', ephemeral: true });
            return;
        }
        const saldoPenerima = economyData.servers[guild.id][targetId] ?? server.settings.startingBalance;
        if (!saldoTidakTerbatas(targetId) && !Number.isSafeInteger(saldoPenerima + jumlah)) {
            await interaction.reply({ content: 'Saldo penerima mencapai batas aman. Transfer dibatalkan.', ephemeral: true });
            return;
        }
        const token = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
        transferDashboardPending.set(token, { guildId: guild.id, fromId: ownerId, toId: targetId, amount: jumlah });
        setTimeout(() => transferDashboardPending.delete(token), 120000);
        await interaction.reply({
            embeds: [new EmbedBuilder().setColor(THEME_COLOR).setTitle('Konfirmasi Transfer')
                .setDescription(`Kirim **${formatUang(jumlah)} koin** kepada ${target}?\nSaldo setelah transfer: **${saldoTidakTerbatas(ownerId) ? '♾️ Unlimited' : `${formatUang(saldo - jumlah)} koin`}**.`)],
            components: [new ActionRowBuilder().addComponents(
                new ButtonBuilder().setCustomId(`dashboard-transfer-confirm:${ownerId}:${token}`).setLabel('Konfirmasi Transfer').setStyle(ButtonStyle.Success),
                new ButtonBuilder().setCustomId(`dashboard-transfer-cancel:${ownerId}:${token}`).setLabel('Batalkan').setStyle(ButtonStyle.Secondary)
            )],
            ephemeral: true
        });
        return;
    }

    if (interaction.isButton() && (customId.startsWith('dashboard-transfer-confirm:') || customId.startsWith('dashboard-transfer-cancel:'))) {
        const [prefix, ownerId, token] = customId.split(':');
        const pending = transferDashboardPending.get(token);
        if (interaction.user.id !== ownerId || !pending || pending.guildId !== guild?.id) {
            await interaction.reply({ content: 'Konfirmasi transfer tidak berlaku atau sudah kedaluwarsa.', ephemeral: true });
            return;
        }
        transferDashboardPending.delete(token);
        if (prefix === 'dashboard-transfer-cancel') {
            await interaction.update({ content: 'Transfer dibatalkan.', embeds: [], components: [] });
            return;
        }
        const uangData = economyData.servers[pending.guildId];
        if (!cukupSaldo(uangData, pending.fromId, pending.amount)) {
            await interaction.update({ content: 'Saldo berubah dan tidak lagi cukup. Transfer tidak dilakukan.', embeds: [], components: [] });
            return;
        }
        const server = ambilDataServer(pending.guildId);
        const pemainPengirim = ambilDataPemain(server, pending.fromId, pending.guildId);
        const pemainPenerima = ambilDataPemain(server, pending.toId, pending.guildId);
        const target = await guild.members.fetch(pending.toId).catch(() => null);
        if (!target || target.user.bot) {
            await interaction.update({ content: 'Penerima tidak lagi tersedia di server. Transfer dibatalkan.', embeds: [], components: [] });
            return;
        }
        const saldoPenerima = uangData[pending.toId] ?? server.settings.startingBalance;
        if (!saldoTidakTerbatas(pending.toId) && !Number.isSafeInteger(saldoPenerima + pending.amount)) {
            await interaction.update({ content: 'Saldo penerima telah mencapai batas aman. Transfer dibatalkan.', embeds: [], components: [] });
            return;
        }
        kurangiSaldo(uangData, pending.fromId, pending.amount);
        tambahSaldo(uangData, pending.toId, pending.amount);
        simpanRiwayat(pemainPengirim, 'transfer keluar', -pending.amount, `ke ${target.user.tag}`);
        simpanRiwayat(pemainPenerima, 'transfer masuk', pending.amount, `dari ${interaction.user.tag}`);
        simpanUang();
        simpanOwoState();
        await interaction.update({ content: `✅ Berhasil mengirim **${formatUang(pending.amount)} koin** kepada **${target.user.tag}**.`, embeds: [], components: [] });
        return;
    }

    if (interaction.isButton() && customId === 'mention-help:open') {
        await interaction.reply({
            embeds: [buatHelpEmbed('ringkasan', false)],
            components: buatMenuHelp(interaction.user.id, 'ringkasan', false),
            ephemeral: true
        });
        return;
    }

    if (interaction.isButton() && customId === 'status:refresh') {
        await interaction.update(buatPayloadStatusBot());
        return;
    }

    if (interaction.isButton() && customId === 'status:reminders') {
        await interaction.reply({
            ...buatPayloadPanelReminder(interaction.user.id, guild?.id || 'dm'),
            ephemeral: true
        });
        return;
    }

    if (interaction.isButton() && customId === 'status:owner-health') {
        if (interaction.user.id !== BOT_OWNER_ID) {
            await interaction.reply({ content: '🔒 Panel kesehatan ini hanya dapat diakses oleh **Owner Bot**.', ephemeral: true });
            return;
        }
        await interaction.reply({
            ...buatPayloadKesehatanOwner(),
            ephemeral: true
        });
        return;
    }

    if (interaction.isButton() && customId.startsWith('ownerhealth:')) {
        if (interaction.user.id !== BOT_OWNER_ID) {
            await interaction.reply({ content: '🔒 Aksi ini hanya tersedia untuk **Owner Bot**.', ephemeral: true });
            return;
        }
        const aksiOwner = customId.split(':')[1];
        if (aksiOwner === 'flush') {
            flushSemuaDataSinkron();
            await interaction.update(buatPayloadKesehatanOwner({ note: '✅ Seluruh data JSON berhasil di-flush ke disk.' }));
            return;
        }
        if (aksiOwner === 'prune') {
            const hasilPrune = optimasiMemoriDanDisk();
            await interaction.update(buatPayloadKesehatanOwner({
                note: `🧹 Optimasi selesai: ${hasilPrune.prunedItems} entri dibersihkan • RSS ${hasilPrune.rssBeforeMb} MB → ${hasilPrune.rssAfterMb} MB.`
            }));
            return;
        }
        await interaction.update(buatPayloadKesehatanOwner());
        return;
    }

    if (customId.startsWith('reminder:') || customId.startsWith('reminder-modal:')) {
        if (interaction.isButton() && customId.startsWith('reminder:snooze:')) {
            const durasiSnooze = customId.split(':')[2] || '10m';
            const pesanLama = interaction.message?.embeds?.[0]?.description || 'Pengingat yang ditunda';
            const dibuat = buatReminderBaru({
                userId: interaction.user.id,
                guildId: guild?.id || null,
                channelId: interaction.channelId,
                durasiText: durasiSnooze,
                messageText: pesanLama
            });
            if (!dibuat.ok) {
                await interaction.reply({ content: `⚠️ ${dibuat.error}`, ephemeral: true });
                return;
            }
            const unix = Math.floor(dibuat.reminder.remindAt / 1000);
            await interaction.reply({
                content: `💤 Pengingat ditunda 10 menit! Saya akan mengingatkan lagi <t:${unix}:R>.`,
                ephemeral: true
            });
            return;
        }

        if (interaction.isModalSubmit() && customId.startsWith('reminder-modal:create:')) {
            const targetGuildId = customId.split(':')[2] || 'dm';
            const durasiInput = interaction.fields.getTextInputValue('duration').trim();
            const pesanInput = interaction.fields.getTextInputValue('message').trim();
            const dibuat = buatReminderBaru({
                userId: interaction.user.id,
                guildId: targetGuildId === 'dm' ? null : targetGuildId,
                channelId: interaction.channelId,
                durasiText: durasiInput,
                messageText: pesanInput
            });
            if (!dibuat.ok) {
                await interaction.reply({ content: `⚠️ ${dibuat.error}`, ephemeral: true });
                return;
            }
            const unix = Math.floor(dibuat.reminder.remindAt / 1000);
            await interaction.reply({
                content: `✅ Pengingat dijadwalkan <t:${unix}:R> (<t:${unix}:t>): **${amanUntukTeksDiscord(dibuat.reminder.message)}**`,
                ...buatPayloadPanelReminder(interaction.user.id, targetGuildId),
                ephemeral: true
            });
            return;
        }

        const [, aksiReminder, targetGuildId, pemilikReminder] = customId.split(':');
        if (pemilikReminder && interaction.user.id !== pemilikReminder) {
            await interaction.reply({
                content: 'Panel reminder ini milik pengguna lain. Ketik `ltn reminder` atau `/reminder` untuk membuka milikmu.',
                ephemeral: true
            });
            return;
        }
        if (interaction.isButton() && aksiReminder === 'open-modal') {
            await interaction.showModal(buatModalReminder(targetGuildId || guild?.id || 'dm'));
            return;
        }
        if (interaction.isButton() && aksiReminder === 'refresh') {
            await interaction.update(buatPayloadPanelReminder(interaction.user.id, targetGuildId || guild?.id || 'dm'));
            return;
        }
        if (interaction.isStringSelectMenu() && aksiReminder === 'delete') {
            const reminderId = interaction.values[0];
            if (!Array.isArray(adminSchedules.reminders)) adminSchedules.reminders = [];
            const targetReminder = adminSchedules.reminders.find(item => item && item.id === reminderId && item.userId === interaction.user.id);
            if (!targetReminder) {
                await interaction.reply({ content: 'ℹ️ Pengingat tersebut sudah selesai atau tidak ditemukan.', ephemeral: true });
                return;
            }
            hapusTimerReminder(reminderId);
            adminSchedules.reminders = adminSchedules.reminders.filter(item => item && item.id !== reminderId);
            simpanAdminSchedules();
            await interaction.update({
                content: `🗑️ Pengingat **${amanUntukTeksDiscord(targetReminder.message.slice(0, 80))}** dibatalkan.`,
                ...buatPayloadPanelReminder(interaction.user.id, targetGuildId || guild?.id || 'dm')
            });
            return;
        }
    }

    if (interaction.isStringSelectMenu() && customId.startsWith('help-select:')) {
        const [, mode, guildIdHelp, userIdHelp] = customId.split(':');
        const adminMode = mode === 'admin';
        const pemilikId = adminMode ? userIdHelp : mode === 'public' ? guildIdHelp : mode;
        const targetGuildId = adminMode ? guildIdHelp : null;
        if (interaction.user.id !== pemilikId) {
            await interaction.reply({
                content: 'Menu bantuan ini dibuka oleh orang lain. Jalankan `ltn help` untuk membuka menu milikmu.',
                ephemeral: true
            });
            return;
        }
        let guildHelp = interaction.guild;
        if (adminMode) {
            if (!targetGuildId) {
                await interaction.reply({ content: 'Menu admin tidak valid. Jalankan `ltn help admin` dari server.', ephemeral: true });
                return;
            }
            try {
                guildHelp = await client.guilds.fetch(targetGuildId);
                const member = await guildHelp.members.fetch(pemilikId);
                if (!member.permissions.has(PermissionsBitField.Flags.ManageGuild)) {
                    await interaction.reply({ content: 'Akses bantuan admin dicabut karena kamu tidak lagi memiliki izin Manage Server.', ephemeral: true });
                    return;
                }
            } catch (error) {
                console.error('Gagal memverifikasi akses menu bantuan admin:', error);
                await interaction.reply({ content: 'Akses bantuan admin tidak dapat diverifikasi. Jalankan kembali `ltn help admin` di server.', ephemeral: true });
                return;
            }
        }
        const kategori = interaction.values[0];
        const kategoriYangDiizinkan = adminMode ? kategoriHelpAdmin : kategoriHelpPublik;
        if (!kategoriYangDiizinkan[kategori]) {
            await interaction.reply({ content: 'Kategori bantuan tidak dikenal. Buka kembali dengan `ltn help`.', ephemeral: true });
            return;
        }
        await interaction.update({
            embeds: [buatHelpEmbed(kategori, adminMode)],
            components: buatMenuHelp(pemilikId, kategori, adminMode, targetGuildId)
        });
        return;
    }

    if (customId.startsWith('verify:') && interaction.isButton()) {
        if (!guild || customId !== `verify:${guild.id}`) {
            await interaction.reply({ content: 'Panel verifikasi ini tidak berlaku di server ini.', ephemeral: true });
            return;
        }
        const roleId = ambilDataServer(guild.id).settings.verifyRoleId;
        const role = roleId && guild.roles.cache.get(roleId);
        const member = await guild.members.fetch(interaction.user.id).catch(error => {
            console.error('Gagal mencari anggota untuk verifikasi:', error);
            return null;
        });
        if (!member || !role) {
            await interaction.reply({ content: 'Role verifikasi tidak tersedia. Hubungi admin server.', ephemeral: true });
            return;
        }
        if (member.roles.cache.has(role.id)) {
            await interaction.reply({ content: '✅ Kamu sudah terverifikasi.', ephemeral: true });
            return;
        }
        try {
            await member.roles.add(role, 'Verifikasi anggota melalui panel');
            await interaction.reply({ content: `✅ Berhasil diverifikasi dan mendapatkan role ${role}.`, ephemeral: true });
        } catch (error) {
            console.error('Gagal memberikan role verifikasi:', error);
            await interaction.reply({ content: '❌ Verifikasi gagal. Admin perlu memeriksa izin Manage Roles dan hierarki role bot.', ephemeral: true });
        }
        return;
    }

    if ((customId.startsWith('ticket-panel:') || customId.startsWith('request-panel:')) && interaction.isButton()) {
        const isLegacyPanel = customId.startsWith('request-panel:');
        const [, targetGuildId, selectedType] = isLegacyPanel
            ? ['request-panel', customId.slice('request-panel:'.length), 'update']
            : customId.split(':');
        const server = guild && ambilDataServer(guild.id);
        if (!guild || targetGuildId !== guild.id ||
            (server.settings.requestPanelChannelId || server.settings.requestChannelId) !== interaction.channelId ||
            server.settings.requestPanelMessageId !== interaction.message.id) {
            await interaction.reply({ content: 'Panel Ticket ini sudah tidak aktif. Hubungi admin server untuk memasang panel baru.', ephemeral: true });
            return;
        }
        if (!TICKET_TYPE_LABELS[selectedType]) {
            await interaction.reply({ content: 'Jenis Ticket tidak dikenal. Gunakan panel Ticket terbaru.', ephemeral: true });
            return;
        }
        const modal = new ModalBuilder()
            .setCustomId(`ticket-modal:${guild.id}:${interaction.user.id}:${interaction.channelId}:${interaction.message.id}:${selectedType}`)
            .setTitle(`Ticket: ${TICKET_TYPE_LABELS[selectedType]}`)
            .addComponents(
                new ActionRowBuilder().addComponents(
                    new TextInputBuilder()
                        .setCustomId('title')
                        .setLabel('Judul ticket')
                        .setPlaceholder('Ringkas inti laporan atau pesanmu')
                        .setStyle(TextInputStyle.Short)
                        .setRequired(true)
                        .setMaxLength(100)
                ),
                new ActionRowBuilder().addComponents(
                    new TextInputBuilder()
                        .setCustomId('detail')
                        .setLabel('Detail ticket')
                        .setPlaceholder('Jelaskan laporan, ide update, atau hal yang ingin disampaikan')
                        .setStyle(TextInputStyle.Paragraph)
                        .setRequired(true)
                        .setMaxLength(1500)
                )
            );
        await interaction.showModal(modal);
        return;
    }

    if (interaction.isModalSubmit() && customId.startsWith('ticket-modal:')) {
        const [, targetGuildId, requesterId, panelChannelId, panelMessageId, ticketType] = customId.split(':');
        if (!guild || targetGuildId !== guild.id || requesterId !== interaction.user.id) {
            await interaction.reply({ content: 'Form Ticket ini tidak berlaku untuk pengguna/server ini.', ephemeral: true });
            return;
        }
        if (!TICKET_TYPE_LABELS[ticketType]) {
            await interaction.reply({ content: 'Jenis Ticket tidak dikenal. Gunakan panel Ticket terbaru.', ephemeral: true });
            return;
        }
        const server = ambilDataServer(guild.id);
        const channelId = server.settings.requestChannelId;
        const configuredPanelChannelId = server.settings.requestPanelChannelId || channelId;
        if (configuredPanelChannelId !== panelChannelId ||
            interaction.channelId !== panelChannelId ||
            server.settings.requestPanelMessageId !== panelMessageId) {
            await interaction.reply({ content: 'Panel Ticket sudah dinonaktifkan atau diperbarui. Gunakan panel terbaru untuk mengirim ticket.', ephemeral: true });
            return;
        }
        const channel = channelId && await guild.channels.fetch(channelId).catch(error => {
            console.error('Gagal mencari channel daftar ticket:', error);
            return null;
        });
        if (!channel || ![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel.type)) {
            await interaction.reply({ content: 'Channel daftar Ticket belum diatur atau tidak tersedia. Hubungi admin server.', ephemeral: true });
            return;
        }
        const title = interaction.fields.getTextInputValue('title').trim();
        const detail = interaction.fields.getTextInputValue('detail').trim();
        if (!title || !detail) {
            await interaction.reply({ content: 'Judul dan detail Ticket tidak boleh kosong.', ephemeral: true });
            return;
        }
        const ticketId = `LTN-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
        const ticketEmbed = new EmbedBuilder()
            .setColor(THEME_COLOR)
            .setTitle(`🎫 [${TICKET_TYPE_LABELS[ticketType]}] ${title}`.slice(0, 256))
            .setAuthor({ name: 'Ticket Anonim' })
            .setDescription(detail)
            .addFields(
                { name: 'Ticket ID', value: `\`${ticketId}\``, inline: true },
                { name: 'Status', value: 'Baru', inline: true },
                { name: 'Jenis', value: TICKET_TYPE_LABELS[ticketType], inline: true },
                { name: 'Pengirim', value: 'Anonim (identitas hanya untuk admin)', inline: true }
            )
            .setTimestamp();
        try {
            await channel.send({
                embeds: [ticketEmbed],
                components: [
                    new ActionRowBuilder().addComponents(
                        new ButtonBuilder()
                            .setCustomId(`ticket-sender:${guild.id}:${interaction.user.id}:${ticketId}`)
                            .setLabel('Lihat Pengirim')
                            .setEmoji('🔒')
                            .setStyle(ButtonStyle.Secondary),
                        new ButtonBuilder()
                            .setCustomId(`ticket-reply:${guild.id}:${interaction.user.id}:${ticketId}`)
                            .setLabel('Balas Ticket')
                            .setEmoji('↩️')
                            .setStyle(ButtonStyle.Primary)
                    )
                ],
                allowedMentions: { parse: [] }
            });
        } catch (error) {
            console.error(`Gagal mengirim Ticket ${ticketId}:`, error);
            await interaction.reply({ content: 'Ticket gagal dikirim. Admin perlu memeriksa izin bot di channel daftar Ticket.', ephemeral: true });
            return;
        }
        await interaction.reply({ content: `✅ Ticket \`${ticketId}\` (${TICKET_TYPE_LABELS[ticketType]}) berhasil dikirim ke tim admin. Admin dapat membalas melalui tombol pada ticket.`, ephemeral: true });
        return;
    }

    if (interaction.isButton() && customId.startsWith('ticket-sender:')) {
        const [, targetGuildId, requesterId, ticketId] = customId.split(':');
        if (!guild || targetGuildId !== guild.id ||
            !interaction.memberPermissions?.has(PermissionsBitField.Flags.ManageGuild)) {
            await interaction.reply({ content: 'Identitas pengirim ticket hanya dapat dilihat oleh admin server.', ephemeral: true });
            return;
        }
        const server = ambilDataServer(guild.id);
        const channelId = server.settings.requestChannelId;
        if (channelId !== interaction.channelId) {
            await interaction.reply({ content: 'Identitas hanya dapat dibuka dari channel daftar Ticket yang dikonfigurasi.', ephemeral: true });
            return;
        }
        const ticketEmbed = interaction.message.embeds[0];
        const ticketIdField = ticketEmbed?.fields.find(field => field.name === 'Ticket ID')?.value;
        const requesterField = ticketEmbed?.fields.find(field => field.name === 'Pengirim')?.value;
        if (ticketIdField !== `\`${ticketId}\`` ||
            requesterField !== 'Anonim (identitas hanya untuk admin)') {
            await interaction.reply({ content: 'Ticket tidak ditemukan atau detailnya tidak cocok.', ephemeral: true });
            return;
        }
        try {
            const requester = await client.users.fetch(requesterId);
            await interaction.reply({
                content: `🔒 Pengirim ticket \`${ticketId}\`: **${requester.tag}** (<@${requester.id}>)`,
                allowedMentions: { parse: [] },
                ephemeral: true
            });
        } catch (error) {
            console.error(`Gagal mencari pengirim Ticket ${ticketId}:`, error);
            await interaction.reply({ content: 'Identitas pengirim tidak dapat diambil saat ini.', ephemeral: true });
        }
        return;
    }

    if (interaction.isButton() && customId.startsWith('ticket-reply:')) {
        const [, targetGuildId, requesterId, ticketId] = customId.split(':');
        const hasManageGuild = interaction.memberPermissions?.has(PermissionsBitField.Flags.ManageGuild);
        const server = guild && ambilDataServer(guild.id);
        const ticketEmbed = interaction.message.embeds[0];
        const ticketIdField = ticketEmbed?.fields.find(field => field.name === 'Ticket ID')?.value;
        const requesterField = ticketEmbed?.fields.find(field => field.name === 'Pengirim')?.value;
        if (!guild || targetGuildId !== guild.id ||
            !hasManageGuild ||
            server.settings.requestChannelId !== interaction.channelId ||
            ticketIdField !== `\`${ticketId}\`` ||
            requesterField !== 'Anonim (identitas hanya untuk admin)') {
            await interaction.reply({ content: 'Tombol balas Ticket hanya berlaku untuk admin di channel daftar Ticket yang benar.', ephemeral: true });
            return;
        }
        const modal = new ModalBuilder()
            .setCustomId(`ticket-reply-modal:${guild.id}:${requesterId}:${ticketId}:${interaction.message.id}`)
            .setTitle(`Balas Ticket ${ticketId}`.slice(0, 45))
            .addComponents(new ActionRowBuilder().addComponents(
                new TextInputBuilder()
                    .setCustomId('response')
                    .setLabel('Pesan balasan')
                    .setPlaceholder('Tulis balasan untuk pengirim ticket')
                    .setStyle(TextInputStyle.Paragraph)
                    .setRequired(true)
                    .setMaxLength(1500)
            ));
        await interaction.showModal(modal);
        return;
    }

    if (interaction.isModalSubmit() && customId.startsWith('ticket-reply-modal:')) {
        const [, targetGuildId, requesterId, ticketId, ticketMessageId] = customId.split(':');
        if (!guild || targetGuildId !== guild.id ||
            !interaction.memberPermissions?.has(PermissionsBitField.Flags.ManageGuild)) {
            await interaction.reply({ content: 'Balasan Ticket hanya dapat dikirim oleh admin dengan izin Manage Server.', ephemeral: true });
            return;
        }
        const server = ambilDataServer(guild.id);
        const channelId = server.settings.requestChannelId;
        const channel = channelId && await guild.channels.fetch(channelId).catch(error => {
            console.error(`Gagal mencari channel untuk membalas Ticket ${ticketId}:`, error);
            return null;
        });
        if (!channel || channel.id !== interaction.channelId || !channel.messages) {
            await interaction.reply({ content: 'Channel daftar Ticket tidak tersedia. Hubungi admin server.', ephemeral: true });
            return;
        }
        const ticketMessage = await channel.messages.fetch(ticketMessageId).catch(error => {
            console.error(`Gagal mencari Ticket ${ticketId} untuk dibalas:`, error);
            return null;
        });
        const ticketEmbed = ticketMessage?.embeds[0];
        const ticketIdField = ticketEmbed?.fields.find(field => field.name === 'Ticket ID')?.value;
        const requesterField = ticketEmbed?.fields.find(field => field.name === 'Pengirim')?.value;
        if (!ticketMessage || ticketIdField !== `\`${ticketId}\`` ||
            requesterField !== 'Anonim (identitas hanya untuk admin)') {
            await interaction.reply({ content: 'Ticket tidak ditemukan atau detailnya tidak cocok. Balasan tidak dikirim.', ephemeral: true });
            return;
        }
        const response = interaction.fields.getTextInputValue('response').trim();
        if (!response) {
            await interaction.reply({ content: 'Pesan balasan tidak boleh kosong.', ephemeral: true });
            return;
        }
        const replyEmbed = new EmbedBuilder()
            .setColor(THEME_COLOR)
            .setTitle(`↩️ Balasan Ticket ${ticketId}`)
            .setAuthor({ name: `Dibalas oleh ${interaction.user.tag}`, iconURL: interaction.user.displayAvatarURL() })
            .setDescription(response)
            .setTimestamp();
        try {
            await channel.send({
                embeds: [replyEmbed],
                allowedMentions: { parse: [] }
            });
        } catch (error) {
            console.error(`Gagal mencatat balasan Ticket ${ticketId}:`, error);
            await interaction.reply({ content: 'Balasan gagal dicatat di channel Ticket. Coba lagi setelah izin bot diperiksa.', ephemeral: true });
            return;
        }
        const fields = ticketEmbed.fields.map(field => field.name === 'Status' ? { ...field, value: 'Direspon' } : field);
        try {
            await ticketMessage.edit({ embeds: [EmbedBuilder.from(ticketEmbed).setFields(fields)] });
        } catch (error) {
            console.error(`Balasan Ticket ${ticketId} tercatat, tetapi status ticket gagal diperbarui:`, error);
        }
        try {
            const requester = await client.users.fetch(requesterId);
            await requester.send({
                embeds: [new EmbedBuilder()
                    .setColor(THEME_COLOR)
                    .setTitle(`Balasan Ticket ${ticketId}`)
                    .setDescription(response)
                    .setFooter({ text: `Server: ${guild.name} • Dibalas oleh ${interaction.user.tag}` })
                    .setTimestamp()],
                allowedMentions: { parse: [] }
            });
        } catch (error) {
            console.error(`Balasan Ticket ${ticketId} tercatat, tetapi DM pengirim gagal dikirim:`, error);
            await interaction.reply({ content: `✅ Balasan Ticket \`${ticketId}\` sudah tercatat di channel, tetapi DM pengirim gagal dikirim.`, ephemeral: true });
            return;
        }
        await interaction.reply({ content: `✅ Balasan Ticket \`${ticketId}\` dicatat di channel dan dikirim melalui DM ke pengirim.`, ephemeral: true });
        return;
    }

    if (customId.startsWith('report:') && interaction.isButton()) {
        if (!guild || customId !== `report:${guild.id}`) {
            await interaction.reply({ content: 'Panel laporan ini tidak berlaku di server ini.', ephemeral: true });
            return;
        }
        const modal = new ModalBuilder().setCustomId(`report-modal:${guild.id}`).setTitle('Kirim Laporan');
        const target = new TextInputBuilder().setCustomId('target').setLabel('Anggota yang dilaporkan (mention/ID)').setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(30);
        const detail = new TextInputBuilder().setCustomId('detail').setLabel('Jelaskan laporan dan bukti').setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(1000);
        modal.addComponents(
            new ActionRowBuilder().addComponents(target),
            new ActionRowBuilder().addComponents(detail)
        );
        await interaction.showModal(modal);
        return;
    }

    if (customId.startsWith('admincfg:') && interaction.isButton()) {
        const [, action, targetGuildId] = customId.split(':');
        if (!guild || targetGuildId !== guild.id || !interaction.memberPermissions?.has(PermissionsBitField.Flags.ManageGuild)) {
            await interaction.reply({ content: '❌ Panel ini hanya dapat digunakan admin server yang memiliki izin Manage Server.', ephemeral: true });
            return;
        }
        const labels = {
            welcome: ['Atur Welcome', 'Mention channel teks atau off'],
            goodbye: ['Atur Goodbye', 'Mention channel teks atau off'],
            autorole: ['Atur Auto-role', 'Mention role atau off'],
            report: ['Atur Channel Laporan', 'Mention channel teks tujuan'],
            verify: ['Atur Role Verifikasi', 'Mention role untuk verifikasi'],
            modlog: ['Atur Log Moderasi', 'Mention channel teks atau off']
        }[action];
        if (!labels) {
            await interaction.reply({ content: 'Aksi panel admin tidak dikenali.', ephemeral: true });
            return;
        }
        const modal = new ModalBuilder().setCustomId(`admincfg-modal:${action}:${guild.id}`).setTitle(labels[0]);
        const input = new TextInputBuilder().setCustomId('value').setLabel(labels[1]).setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(100);
        modal.addComponents(new ActionRowBuilder().addComponents(input));
        await interaction.showModal(modal);
        return;
    }

    if (interaction.isModalSubmit() && customId.startsWith('report-modal:')) {
        if (!guild || customId !== `report-modal:${guild.id}`) {
            await interaction.reply({ content: 'Form laporan ini tidak berlaku di server ini.', ephemeral: true });
            return;
        }
        const server = ambilDataServer(guild.id);
        const channelId = server.settings.reportChannelId || modLogConfig[guild.id];
        const channel = channelId && await guild.channels.fetch(channelId).catch(error => {
            console.error('Gagal mencari channel laporan:', error);
            return null;
        });
        if (!channel?.isTextBased()) {
            await interaction.reply({ content: 'Channel laporan belum diatur. Hubungi admin server.', ephemeral: true });
            return;
        }
        const targetText = interaction.fields.getTextInputValue('target').trim();
        const targetId = targetText.match(/^<@!?(\d{17,20})>$/)?.[1] || (/^\d{17,20}$/.test(targetText) ? targetText : null);
        const detail = interaction.fields.getTextInputValue('detail').trim();
        try {
            await channel.send({
                embeds: [new EmbedBuilder().setColor(THEME_COLOR).setTitle('🚩 Laporan Anggota')
                    .addFields(
                        { name: 'Pelapor', value: `${interaction.user} (\`${interaction.user.tag}\`)` },
                        { name: 'Target', value: targetId ? `<@${targetId}> (\`${targetId}\`)` : (targetText || 'Tidak disebutkan') },
                        { name: 'Detail', value: detail.slice(0, 1000) }
                    ).setTimestamp()],
                allowedMentions: { parse: [] }
            });
            catatLogMod(guild.id, `🚩 Laporan baru dikirim oleh ${interaction.user.tag}. Target: ${targetId || 'tidak disebutkan'}.`);
            await interaction.reply({ content: '✅ Laporan berhasil dikirim secara rahasia kepada tim moderasi.', ephemeral: true });
        } catch (error) {
            console.error('Gagal meneruskan laporan anggota:', error);
            await interaction.reply({ content: '❌ Laporan gagal dikirim. Coba lagi atau hubungi admin.', ephemeral: true });
        }
        return;
    }

    if (interaction.isModalSubmit() && customId.startsWith('admincfg-modal:')) {
        const [, action, targetGuildId] = customId.split(':');
        if (!guild || targetGuildId !== guild.id || !interaction.memberPermissions?.has(PermissionsBitField.Flags.ManageGuild)) {
            await interaction.reply({ content: '❌ Hanya admin dengan izin Manage Server yang dapat mengubah pengaturan ini.', ephemeral: true });
            return;
        }
        const server = ambilDataServer(guild.id);
        const value = interaction.fields.getTextInputValue('value').trim();
        const channelId = value.match(/^<#(\d{17,20})>$/)?.[1];
        const roleId = value.match(/^<@&(\d{17,20})>$/)?.[1];
        if (action === 'welcome' || action === 'goodbye') {
            const key = `${action}ChannelId`;
            if (value.toLowerCase() === 'off') delete server.settings[key];
            else if (!channelId || !guild.channels.cache.get(channelId)?.isTextBased()) {
                await interaction.reply({ content: 'Masukkan mention channel teks yang valid atau `off`.', ephemeral: true });
                return;
            } else server.settings[key] = channelId;
            simpanOwoState();
            await interaction.reply({ content: `✅ Pengaturan ${action} berhasil diperbarui.`, ephemeral: true });
            return;
        }
        if (action === 'autorole' || action === 'verify') {
            const key = action === 'autorole' ? 'autoroleId' : 'verifyRoleId';
            if (value.toLowerCase() === 'off' && action === 'autorole') delete server.settings[key];
            else if (!roleId || !guild.roles.cache.has(roleId)) {
                await interaction.reply({ content: 'Masukkan mention role yang valid.', ephemeral: true });
                return;
            } else server.settings[key] = roleId;
            simpanOwoState();
            await interaction.reply({ content: `✅ Pengaturan role ${action} berhasil diperbarui.`, ephemeral: true });
            return;
        }
        if (action === 'report' || action === 'modlog') {
            if (action === 'modlog' && value.toLowerCase() === 'off') {
                delete modLogConfig[guild.id];
                simpanModLog();
            } else if (!channelId || !guild.channels.cache.get(channelId)?.isTextBased()) {
                await interaction.reply({ content: 'Masukkan mention channel teks yang valid' + (action === 'modlog' ? ' atau `off`.' : '.'), ephemeral: true });
                return;
            } else if (action === 'report') server.settings.reportChannelId = channelId;
            else modLogConfig[guild.id] = channelId;
            simpanOwoState();
            if (action === 'modlog') simpanModLog();
            await interaction.reply({ content: `✅ Pengaturan ${action} berhasil diperbarui.`, ephemeral: true });
            return;
        }
        await interaction.reply({ content: 'Aksi konfigurasi tidak dikenal.', ephemeral: true });
        return;
    }

    const sharedPanel = interaction.isButton() && interaction.customId.startsWith('tempvoice-shared:');
    const prefix = sharedPanel
        ? 'tempvoice-shared:'
        : interaction.isButton()
            ? 'tempvoice:'
            : interaction.isUserSelectMenu()
                ? 'tempvoice-user:'
                : interaction.isStringSelectMenu()
                    ? 'tempvoice-preset:'
                    : 'tempvoice-modal:';
    if (!interaction.customId.startsWith(prefix)) return;

    let action;
    let roomId;
    let panelOwnerId;
    if (!guild) {
        await interaction.reply({ content: 'Panel hanya dapat digunakan di server.', ephemeral: true });
        return;
    }

    const server = ambilDataServer(guild.id);
    if (sharedPanel) {
        const [, sharedAction, targetGuildId] = interaction.customId.split(':');
        if (
            targetGuildId !== guild.id ||
            server.voice.panelChannelId !== interaction.channelId ||
            server.voice.panelMessageId !== interaction.message.id
        ) {
            await interaction.reply({ content: 'Panel voice bersama ini sudah tidak aktif. Minta admin mengirim panel terbaru.', ephemeral: true });
            return;
        }
        action = sharedAction;
        roomId = interaction.member?.voice?.channelId;
        if (!roomId) {
            await interaction.reply({ content: 'Masuk ke voice sementara milikmu terlebih dahulu untuk menggunakan panel bersama.', ephemeral: true });
            return;
        }
    } else if (prefix === 'tempvoice-preset:') {
        const parts = interaction.customId.split(':');
        action = 'apply-preset';
        roomId = parts[1];
        panelOwnerId = parts[2];
    } else {
        const parts = interaction.customId.split(':');
        [, action, roomId, panelOwnerId] = parts;
    }
    const ownerId = server.voice.rooms[roomId];
    const room = guild.channels.cache.get(roomId);
    if (!ownerId || !room || room.type !== ChannelType.GuildVoice) {
        await interaction.reply({ content: 'Voice sementara ini sudah tidak tersedia.', ephemeral: true });
        return;
    }

    const isOwner = interaction.user.id === ownerId;
    if (sharedPanel && !isOwner && action !== 'claim') {
        await interaction.reply({ content: `Panel ini hanya dapat digunakan pemilik voice (<@${ownerId}>).`, ephemeral: true });
        return;
    }
    if (action === 'claim') {
        const pemilikLama = room.members.get(ownerId);
        if (pemilikLama) {
            await interaction.reply({ content: 'Pemilik voice masih berada di channel. Minta pemilik memakai tombol Transfer.', ephemeral: true });
            return;
        }
        if (!room.members.has(interaction.user.id)) {
            await interaction.reply({ content: 'Untuk mengambil alih voice, kamu harus berada di dalam channel tersebut.', ephemeral: true });
            return;
        }
        try {
            await room.permissionOverwrites.edit(interaction.user.id, {
                ViewChannel: true,
                Connect: true,
                Speak: true
            });
            server.voice.rooms[roomId] = interaction.user.id;
            simpanOwoState();
            catatAksiPanelVoice(guild.id, room, interaction.user, 'mengklaim kepemilikan voice');
            await interaction.reply({ content: `👑 Kamu sekarang pemilik **${room.name}**.`, ephemeral: true });
        } catch (error) {
            console.error('Gagal mengklaim voice sementara:', error);
            await interaction.reply({ content: '❌ Gagal mengambil alih voice. Periksa izin bot.', ephemeral: true });
        }
        return;
    }

    if (!isOwner) {
        await interaction.reply({ content: `Panel ini hanya dapat digunakan pemilik voice (<@${ownerId}>).`, ephemeral: true });
        return;
    }

    if (interaction.isStringSelectMenu() && action === 'apply-preset') {
        if (panelOwnerId !== ownerId) {
            await interaction.reply({ content: 'Menu preset ini tidak berlaku lagi.', ephemeral: true });
            return;
        }
        const presetId = interaction.values[0];
        const preset = VOICE_ROOM_PRESETS[presetId];
        if (!preset) {
            await interaction.reply({ content: '⚠️ Preset voice tidak ditemukan.', ephemeral: true });
            return;
        }
        try {
            const pemilik = await guild.members.fetch(ownerId).catch(() => null);
            const namaBaru = `${preset.prefix} • ${pemilik?.displayName || interaction.user.username}`.slice(0, 100);
            const maxBitrate = guild.maximumBitrate || 96000;
            const bitrate = Math.min(preset.bitrate, maxBitrate);
            await room.edit({
                name: namaBaru,
                userLimit: preset.limit,
                bitrate
            }, `Terapkan preset ${preset.label} oleh ${interaction.user.tag}`);
            await room.permissionOverwrites.edit(guild.roles.everyone.id, preset.locked
                ? { ViewChannel: false, Connect: false }
                : { ViewChannel: null, Connect: null });
            await room.permissionOverwrites.edit(ownerId, {
                ViewChannel: true,
                Connect: true,
                Speak: true
            });
            catatAksiPanelVoice(guild.id, room, interaction.user, `menerapkan preset ${preset.label}`);
            await interaction.update({
                content: `${preset.emoji} Preset **${preset.label}** diterapkan ke **${namaBaru}** (batas ${preset.limit} orang, ${preset.locked ? 'terkunci' : 'terbuka'}).`,
                components: []
            });
        } catch (error) {
            console.error('Gagal menerapkan preset voice:', error);
            await interaction.reply({ content: '❌ Gagal menerapkan preset voice. Periksa izin **Manage Channels** bot.', ephemeral: true }).catch(() => {});
        }
        return;
    }

    if (interaction.isButton() && action === 'preset') {
        await interaction.reply({
            content: `🎛️ Pilih preset konfigurasi instan untuk **${room.name}**:`,
            components: [buatMenuPresetVoice(roomId, ownerId)],
            ephemeral: true
        });
        return;
    }

    if (interaction.isButton() && action === 'info') {
        const everyoneOverwrite = room.permissionOverwrites.cache.get(guild.roles.everyone.id);
        const embed = new EmbedBuilder()
            .setColor(THEME_COLOR)
            .setTitle('Voice Room Information')
            .setDescription(`Informasi untuk **${room.name}**.`)
            .addFields(
                { name: 'Owner', value: `<@${ownerId}>`, inline: true },
                { name: 'Members', value: `${room.members.size}`, inline: true },
                { name: 'User limit', value: room.userLimit ? `${room.userLimit}` : 'Unlimited', inline: true },
                {
                    name: 'Kunci',
                    value: everyoneOverwrite?.deny.has(PermissionsBitField.Flags.ViewChannel) ? 'Terkunci' : 'Terbuka',
                    inline: true
                }
            );
        await interaction.reply({ embeds: [embed], ephemeral: true });
        return;
    }

    if (interaction.isButton() && action === 'log') {
        const events = (adminLogs[guild.id] || [])
            .filter(item => item?.type === 'voice-panel' && typeof item.text === 'string' && item.text.includes(`(${room.id})`))
            .slice(-8)
            .reverse();
        const embed = new EmbedBuilder()
            .setColor(THEME_COLOR)
            .setTitle(`Voice Room Log • ${room.name}`)
            .setDescription(events.length
                ? events.map(item => `• <t:${Math.floor(item.at / 1000)}:t> ${amanUntukTeksDiscord(item.text.replace(/^🔊 \[VOICE PANEL\] /, '').replace(` (${room.id}).`, ''))}`).join('\n').slice(0, 4000)
                : 'Belum ada aktivitas panel yang tercatat untuk room ini.');
        await interaction.reply({ embeds: [embed], ephemeral: true });
        return;
    }

    if (interaction.isUserSelectMenu()) {
        const actionsAnggota = ['trust', 'untrust', 'invite', 'kick', 'block', 'unblock', 'transfer'];
        if (panelOwnerId !== ownerId || !actionsAnggota.includes(action) || interaction.values.length !== 1) {
            await interaction.reply({ content: 'Pilihan anggota tidak valid. Buka kembali panel voice dan coba lagi.', ephemeral: true });
            return;
        }
        try {
            await interaction.deferUpdate();
            await jalankanAksiAnggotaVoice(interaction, room, action, interaction.values[0], server, ownerId);
            await interaction.editReply({ content: 'Pilihan anggota sudah diproses.', components: [] });
        } catch (error) {
            console.error(`Gagal menjalankan aksi voice ${action} dari menu anggota:`, error);
            await interaction.followUp({ content: '❌ Aksi gagal diterapkan. Pastikan bot memiliki izin yang dibutuhkan.', ephemeral: true }).catch(replyError => {
                console.error('Gagal mengirim respons error menu anggota voice:', replyError);
            });
            await interaction.editReply({ content: 'Aksi gagal. Pilih anggota melalui panel untuk mencoba lagi.', components: [] }).catch(replyError => {
                console.error('Gagal menonaktifkan menu anggota voice:', replyError);
            });
        }
        return;
    }

    if (interaction.isButton() && ['name', 'limit', 'trust', 'untrust', 'invite', 'kick', 'block', 'unblock', 'transfer', 'delete', 'reset'].includes(action)) {
        if (['trust', 'untrust', 'invite', 'kick', 'block', 'unblock', 'transfer'].includes(action)) {
            const instruksi = action === 'transfer' || action === 'kick'
                ? 'Cari nama anggota, lalu pilih. Anggota harus sedang berada di voice channel ini.'
                : 'Cari nama anggota di kotak pencarian Discord, lalu pilih dari daftar.';
            await interaction.reply({
                content: `${instruksi}\nPilihan anggota hanya dapat digunakan oleh pemilik voice dan berlaku untuk **${room.name}**.`,
                components: [buatMenuPilihAnggotaVoice(action, roomId, ownerId)],
                ephemeral: true
            });
            return;
        }
        const modal = buatModalVoice(action, roomId);
        await interaction.showModal(modal);
        return;
    }

    if (interaction.isButton()) {
        try {
            const everyoneId = guild.roles.everyone.id;
            const everyoneOverwrite = room.permissionOverwrites.cache.get(everyoneId);

            if (action === 'lock') {
                const isLocked = everyoneOverwrite?.deny.has(PermissionsBitField.Flags.ViewChannel) || false;
                await room.permissionOverwrites.edit(everyoneId, {
                    ViewChannel: isLocked ? null : false,
                    Connect: isLocked ? null : false
                });
                await room.permissionOverwrites.edit(ownerId, {
                    ViewChannel: true,
                    Connect: true,
                    Speak: true
                });
                catatAksiPanelVoice(guild.id, room, interaction.user, isLocked ? 'membuka kunci room' : 'mengunci room');
                await interaction.reply({ content: isLocked ? '🔓 Room sekarang dapat diakses oleh semua anggota.' : '🔒 Room sekarang terkunci; hanya anggota yang diundang/trusted dapat melihatnya.', ephemeral: true });
                return;
            }

            if (action === 'delete') {
                await interaction.reply({ content: 'Gunakan form konfirmasi yang dibuka untuk menghapus voice.', ephemeral: true });
                return;
            }

            await interaction.reply({ content: 'Tombol tidak dikenali.', ephemeral: true });
        } catch (error) {
            console.error(`Gagal menjalankan tombol voice ${action}:`, error);
            await interaction.reply({ content: '❌ Pengaturan voice gagal diterapkan. Periksa izin **Manage Channels** bot.', ephemeral: true }).catch(replyError => {
                console.error('Gagal mengirim respons error panel voice:', replyError);
            });
        }
        return;
    }

    const nilai = interaction.fields.getTextInputValue('value').trim();
    try {
        if (action === 'delete') {
            if (nilai !== 'DELETE') {
                await interaction.reply({ content: 'Konfirmasi tidak cocok. Voice tidak dihapus.', ephemeral: true });
                return;
            }
            catatAksiPanelVoice(guild.id, room, interaction.user, 'menghapus voice sementara');
            await interaction.reply({ content: '🗑️ Menghapus voice sementara...', ephemeral: true });
            await room.delete(`Dihapus pemilik ${interaction.user.tag}`);
            return;
        }

        if (action === 'reset') {
            if (nilai !== 'RESET') {
                await interaction.reply({ content: 'Konfirmasi tidak cocok. Pengaturan voice tidak diubah.', ephemeral: true });
                return;
            }
            const pemilik = await guild.members.fetch(ownerId);
            await room.edit({
                name: `🔊 ${pemilik.displayName}`.slice(0, 100),
                userLimit: 0,
                permissionOverwrites: [
                    {
                        id: guild.roles.everyone.id,
                        allow: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.Connect]
                    },
                    {
                        id: ownerId,
                        allow: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.Connect, PermissionsBitField.Flags.Speak]
                    }
                ]
            }, `Reset pengaturan oleh ${interaction.user.tag}`);
            catatAksiPanelVoice(guild.id, room, interaction.user, 'mereset pengaturan voice');
            await interaction.reply({ content: '✅ Pengaturan direset. Izin khusus anggota dan batas pengguna dikembalikan ke default.', ephemeral: true });
            return;
        }

        if (action === 'name') {
            if (!nilai || nilai.length > 100) {
                await interaction.reply({ content: 'Nama channel harus berisi 1–100 karakter.', ephemeral: true });
                return;
            }
            await room.setName(nilai);
            catatAksiPanelVoice(guild.id, room, interaction.user, `mengubah nama channel menjadi ${nilai}`);
            await interaction.reply({ content: `✅ Nama channel diubah menjadi **${nilai}**.`, ephemeral: true });
            return;
        }

        if (action === 'limit') {
            const jumlah = Number(nilai);
            if (!Number.isInteger(jumlah) || jumlah < 0 || jumlah > 99) {
                await interaction.reply({ content: 'Batas anggota harus 0–99 (0 berarti tanpa batas).', ephemeral: true });
                return;
            }
            await room.setUserLimit(jumlah);
            catatAksiPanelVoice(guild.id, room, interaction.user, `mengatur batas anggota menjadi ${jumlah || 'tanpa batas'}`);
            await interaction.reply({ content: `✅ Batas anggota diatur ke **${jumlah || 'tanpa batas'}**.`, ephemeral: true });
            return;
        }

        const targetId = nilai.match(/^<@!?(\d{17,20})>$/)?.[1] || ( /^\d{17,20}$/.test(nilai) ? nilai : null );
        if (!targetId) {
            await interaction.reply({ content: 'Masukkan mention atau ID anggota Discord yang valid.', ephemeral: true });
            return;
        }
        const target = await guild.members.fetch(targetId).catch(() => null);
        if (!target || target.user.bot || target.id === ownerId) {
            await interaction.reply({ content: 'Anggota tidak valid atau merupakan pemilik channel.', ephemeral: true });
            return;
        }

        if (action === 'transfer' && target.voice.channelId !== roomId) {
            await interaction.reply({ content: 'Anggota yang menerima kepemilikan harus sedang berada di room ini.', ephemeral: true });
            return;
        }

        if (action === 'kick') {
            if (target.voice.channelId !== roomId) {
                await interaction.reply({ content: 'Anggota tersebut tidak berada di room ini.', ephemeral: true });
                return;
            }
            await target.voice.disconnect('Dikeluarkan oleh pemilik voice sementara');
            await interaction.reply({ content: `👢 ${target.user.tag} dikeluarkan dari room.`, ephemeral: true });
            return;
        }

        if (action === 'trust' || action === 'invite' || action === 'untrust' || action === 'block' || action === 'unblock') {
            if (action === 'untrust' || action === 'unblock') {
                await room.permissionOverwrites.delete(target.id);
                await interaction.reply({ content: `✅ Izin khusus ${target.user.tag} dihapus.`, ephemeral: true });
                return;
            }
            await room.permissionOverwrites.edit(target.id, action === 'block'
                ? { ViewChannel: false, Connect: false }
                : { ViewChannel: true, Connect: true, Speak: true });
            await interaction.reply({
                content: action === 'block'
                    ? `⛔ ${target.user.tag} diblokir dari room.`
                    : `✅ ${target.user.tag} sekarang dapat melihat dan masuk ke room.`,
                ephemeral: true
            });
            return;
        }

        if (action === 'transfer') {
            await room.permissionOverwrites.edit(target.id, { ViewChannel: true, Connect: true, Speak: true });
            await room.permissionOverwrites.edit(ownerId, { ViewChannel: null, Connect: null, Speak: null });
            server.voice.rooms[roomId] = target.id;
            simpanOwoState();
            await interaction.reply({ content: `👑 Kepemilikan room dipindahkan ke ${target}.`, ephemeral: true });
            return;
        }

        await interaction.reply({ content: 'Aksi panel tidak dikenali.', ephemeral: true });
    } catch (error) {
        console.error(`Gagal menjalankan aksi panel voice ${action}:`, error);
        await balasInteraksiAman(interaction, { content: '❌ Pengaturan gagal diterapkan. Pastikan bot memiliki izin yang dibutuhkan.', ephemeral: true });
    }
    } catch (error) {
        if (!apakahErrorInteraksiKedaluwarsa(error)) {
            console.error('❌ Gagal memproses interactionCreate:', error);
        }
        await balasInteraksiAman(interaction, {
            content: '⚠️ Terjadi gangguan sementara saat memproses interaksi. Silakan coba lagi.',
            ephemeral: true
        });
    }
});

client.on('guildMemberAdd', async member => {
    try {
        if (member.user.bot) return;
        const settings = ambilDataServer(member.guild.id).settings;
        if (settings.autoroleId) {
            const role = member.guild.roles.cache.get(settings.autoroleId);
            if (role) {
                try {
                    await kirimDenganRetry(() => member.roles.add(role, 'Auto-role anggota baru'), { maxAttempts: 2, label: 'Auto-role' });
                } catch (error) {
                    console.error(`Gagal memberikan auto-role kepada ${member.user.tag}:`, error);
                }
            } else {
                console.error(`Role auto-role ${settings.autoroleId} tidak ditemukan di server ${member.guild.id}.`);
            }
        }
        if (settings.welcomeChannelId) {
            const channel = member.guild.channels.cache.get(settings.welcomeChannelId);
            if (channel?.isTextBased()) {
                try {
                    const payload = await buatPesanMember(member, settings, 'welcome');
                    await kirimDenganRetry(() => channel.send(payload), { maxAttempts: 2, label: 'Welcome message' });
                } catch (error) {
                    console.error('Gagal mengirim pesan welcome:', error);
                }
            } else {
                console.error(`Channel welcome ${settings.welcomeChannelId} tidak tersedia di server ${member.guild.id}.`);
            }
        }
    } catch (error) {
        console.error('Gagal memproses guildMemberAdd:', error);
    }
});

client.on('guildMemberRemove', async member => {
    try {
        if (member.user.bot) return;
        const settings = ambilDataServer(member.guild.id).settings;
        if (!settings.goodbyeChannelId) return;
        let channel;
        try {
            channel = await member.guild.channels.fetch(settings.goodbyeChannelId);
        } catch (error) {
            console.error(`Gagal mengambil channel goodbye ${settings.goodbyeChannelId} di server ${member.guild.id}:`, error);
            return;
        }
        if (!channel?.isTextBased() || typeof channel.send !== 'function') {
            console.error(`Channel goodbye ${settings.goodbyeChannelId} tidak tersedia di server ${member.guild.id}.`);
            return;
        }
        try {
            const payload = await buatPesanMember(member, settings, 'goodbye');
            await kirimDenganRetry(() => channel.send(payload), { maxAttempts: 2, label: 'Goodbye message' });
        } catch (error) {
            console.error('Gagal mengirim pesan goodbye:', error);
        }
    } catch (error) {
        console.error('Gagal memproses guildMemberRemove:', error);
    }
});

client.on('voiceStateUpdate', async (oldState, newState) => {
    let acquiredLockKey;
    try {
        const memberVoice = newState.member || oldState.member;
        const guild = newState.guild || oldState.guild;
        if (!guild) return;
        const serverVoice = ambilDataServer(guild.id);
        if (
            memberVoice &&
            !memberVoice.user.bot &&
            newState.channelId &&
            newState.channelId === serverVoice.voice.lobbyId &&
            oldState.channelId !== newState.channelId
        ) {
            const lockKey = `${guild.id}:${memberVoice.id}`;
            if (!voiceCreationLocks.has(lockKey)) {
                voiceCreationLocks.add(lockKey);
                acquiredLockKey = lockKey;
                let room;
                try {
                    const lobby = guild.channels.cache.get(serverVoice.voice.lobbyId);
                    if (!lobby || ![ChannelType.GuildVoice, ChannelType.GuildStageVoice].includes(lobby.type)) {
                        throw new Error(`Lobby voice ${serverVoice.voice.lobbyId} tidak ditemukan atau bukan voice channel.`);
                    }

                    room = await guild.channels.create({
                        name: `🔊 ${memberVoice.displayName}`.slice(0, 100),
                        type: ChannelType.GuildVoice,
                        parent: serverVoice.voice.categoryId || lobby.parentId || undefined,
                        permissionOverwrites: [
                            { id: guild.roles.everyone.id, allow: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.Connect] },
                            { id: memberVoice.id, allow: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.Connect, PermissionsBitField.Flags.Speak] }
                        ],
                        reason: `Voice sementara untuk ${memberVoice.user.tag}`
                    });
                    serverVoice.voice.rooms[room.id] = memberVoice.id;
                    const pemainVoice = ambilDataPemain(serverVoice, memberVoice.id, guild.id);
                    const sekarangVoice = Date.now();
                    if (sekarangVoice - (pemainVoice.lastTempVoiceXpAt || 0) >= 15 * 60 * 1000) {
                        pemainVoice.lastTempVoiceXpAt = sekarangVoice;
                        await tambahXpPemain(memberVoice, pemainVoice, 10, null);
                    }
                    simpanOwoState();
                    await memberVoice.voice.setChannel(room, 'Masuk ke voice sementara yang baru dibuat');
                } catch (error) {
                    console.error('Gagal membuat voice sementara:', error);
                    if (room) {
                        delete serverVoice.voice.rooms[room.id];
                        simpanOwoState();
                        await room.delete('Pembuatan voice sementara gagal').catch(deleteError => {
                            console.error('Gagal membersihkan voice yang tidak terpakai:', deleteError);
                        });
                    }
                    memberVoice.send('⚠️ Bot tidak bisa membuat atau memindahkanmu ke voice sementara. Periksa izin **Manage Channels** dan **Move Members** bot.').catch(dmError => {
                        console.error('Gagal memberi tahu anggota tentang kegagalan voice sementara:', dmError);
                    });
                }
                if (room) {
                    try {
                        await room.send({
                            content: `${memberVoice}, voice sementara milikmu sudah siap. Tombol panel hanya dapat digunakan oleh pemilik channel.`,
                            ...buatPanelVoice(room, memberVoice.id)
                        });
                    } catch (error) {
                        console.error('Gagal mengirim pesan sambutan voice sementara:', error);
                    }
                }
                voiceCreationLocks.delete(lockKey);
                acquiredLockKey = null;
            }
        }

        const stateMusik = musicQueues.get(guild.id);
        if (stateMusik?.connection) {
            const musicChId = stateMusik.connection.joinConfig?.channelId;
            if (musicChId && (oldState.channelId === musicChId || newState.channelId === musicChId)) {
                const musicCh = guild.channels.cache.get(musicChId);
                const humanCount = musicCh?.members
                    ? [...musicCh.members.values()].filter(m => m?.user && !m.user.bot).length
                    : 0;
                if (humanCount === 0) jadwalkanIdleMusik(stateMusik, 'empty');
                else if (stateMusik.current || stateMusik.queue.length > 0) batalkanIdleMusik(stateMusik);
            }
        }

        if (oldState.channelId && oldState.channelId !== newState.channelId && serverVoice.voice.rooms[oldState.channelId]) {
            const oldRoom = guild.channels.cache.get(oldState.channelId);
            const connection = getVoiceConnection(guild.id);
            const botInRoom =
                oldRoom?.members.has(client.user.id) ||
                guild.members.me?.voice.channelId === oldState.channelId;
            const botJoiningRoom =
                connection?.joinConfig.channelId === oldState.channelId &&
                connection.state.status !== 'destroyed';
            if (oldRoom?.type === ChannelType.GuildVoice && oldRoom.members.size === 0 && !botInRoom && !botJoiningRoom) {
                try {
                    await oldRoom.delete('Voice sementara kosong');
                    delete serverVoice.voice.rooms[oldState.channelId];
                    simpanOwoState();
                } catch (error) {
                    console.error('Gagal menghapus voice sementara yang kosong:', error);
                }
            }
        }

        const member = newState.member || oldState.member;
        if (member?.user && !member.user.bot) {
            const voiceEvents = [];
            if (!oldState.channelId && newState.channelId) {
                voiceEvents.push({ channel: newState.channel, type: 'join' });
            } else if (oldState.channelId && !newState.channelId) {
                voiceEvents.push({ channel: oldState.channel, type: 'leave' });
            } else if (oldState.channelId && newState.channelId && oldState.channelId !== newState.channelId) {
                voiceEvents.push(
                    { channel: oldState.channel, type: 'leave' },
                    { channel: newState.channel, type: 'join' }
                );
            }

            for (const { channel, type } of voiceEvents) {
                if (!channel || typeof channel.send !== 'function') continue;
                try {
                    await channel.send({
                        embeds: [buatEmbedLogVoice(member, type)],
                        allowedMentions: { users: [member.id] }
                    });
                } catch (error) {
                    console.error(`Gagal mengirim log ${type} voice ke chat channel ${channel.id}:`, error);
                }
            }
        }

    } catch (error) {
        if (acquiredLockKey) voiceCreationLocks.delete(acquiredLockKey);
        console.error('Gagal memproses perubahan status voice:', error);
    }
});

client.on('channelDelete', channel => {
    if (!channel.guild) return;
    const serverVoice = ambilDataServer(channel.guild.id);
    let berubah = false;
    if (serverVoice.voice.rooms[channel.id]) {
        delete serverVoice.voice.rooms[channel.id];
        berubah = true;
    }
    if (serverVoice.voice.lobbyId === channel.id) {
        delete serverVoice.voice.lobbyId;
        delete serverVoice.voice.categoryId;
        berubah = true;
    }
    if (berubah) simpanOwoState();
});

// ==========================================
// PENJAGA PROCESS GLOBAL & LOGIN AUTO-RETRY
// ==========================================
process.on('unhandledRejection', reason => {
    if (apakahErrorInteraksiKedaluwarsa(reason)) return;
    console.error('❌ Unhandled Promise Rejection (bot tetap hidup):', reason);
});

process.on('uncaughtException', error => {
    console.error('❌ Uncaught Exception (bot tetap hidup):', error);
    flushSemuaDataSinkron();
});

process.on('beforeExit', () => {
    flushSemuaDataSinkron();
});

for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
        console.log(`🛑 Menerima sinyal ${signal}, menyimpan seluruh data sebelum berhenti...`);
        flushSemuaDataSinkron();
        process.exit(0);
    });
}

async function loginDenganRetry() {
    const token = process.env.TOKEN;
    if (!token) {
        console.error('❌ Variabel environment TOKEN tidak ditemukan!');
        process.exit(1);
    }

    let percobaan = 0;
    while (true) {
        percobaan++;
        try {
            await client.login(token);
            return;
        } catch (error) {
            if (error?.code === 'TokenInvalid' || error?.code === 'DisallowedIntents') {
                console.error('❌ Login Discord gagal permanen (cek TOKEN / Intents di Discord Developer Portal):', error);
                process.exit(1);
            }
            const delayMs = Math.min(60_000, 5_000 * (2 ** Math.min(percobaan - 1, 4)));
            console.error(`⚠️ Gagal login ke Discord (percobaan #${percobaan}): ${error?.code || error?.message || error}. Mencoba ulang dalam ${delayMs / 1000} detik...`);
            await jeda(delayMs);
        }
    }
}

void loginDenganRetry();