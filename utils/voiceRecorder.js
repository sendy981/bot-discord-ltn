const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const {
  joinVoiceChannel,
  EndBehaviorType,
  entersState,
  VoiceConnectionStatus,
} = require('@discordjs/voice');
const prism = require('prism-media');
const ffmpegPath = require('ffmpeg-static');

const activeRecordings = new Map();

const RECORDINGS_DIR = path.join(__dirname, '..', 'recordings');
if (!fs.existsSync(RECORDINGS_DIR)) {
  fs.mkdirSync(RECORDINGS_DIR, { recursive: true });
}

async function startRecording(voiceChannel, targetUserId) {
  const guildId = voiceChannel.guild.id;

  if (activeRecordings.has(guildId)) {
    throw new Error('Lagi merekam nih! Ketik `ltnstop` dulu ya.');
  }

  const connection = joinVoiceChannel({
    channelId: voiceChannel.id,
    guildId: guildId,
    adapterCreator: voiceChannel.guild.voiceAdapterCreator,
    selfDeaf: false,
    selfMute: true,
  });

  await entersState(connection, VoiceConnectionStatus.Ready, 20_000);

  const pcmPath = path.join(RECORDINGS_DIR, `${guildId}-${Date.now()}.pcm`);
  const mp3Path = pcmPath.replace('.pcm', '.mp3');
  const writeStream = fs.createWriteStream(pcmPath);

  const opusStream = connection.receiver.subscribe(targetUserId, {
    end: { behavior: EndBehaviorType.Manual },
  });

  const opusDecoder = new prism.opus.Decoder({
    rate: 48000,
    channels: 2,
    frameSize: 960,
  });

  opusStream.pipe(opusDecoder).pipe(writeStream);

  activeRecordings.set(guildId, {
    connection,
    opusStream,
    opusDecoder,
    writeStream,
    pcmPath,
    mp3Path,
  });
}

function stopRecording(guildId) {
  return new Promise((resolve, reject) => {
    const session = activeRecordings.get(guildId);
    if (!session) {
      return reject(new Error('Belum ada yang direkam kok.'));
    }

    const { connection, opusStream, opusDecoder, writeStream, pcmPath, mp3Path } = session;
    activeRecordings.delete(guildId);

    opusStream.destroy();
    opusDecoder.destroy();
    writeStream.end();
    connection.destroy();

    writeStream.on('finish', () => {
      const stats = fs.statSync(pcmPath);
      if (stats.size === 0) {
        fs.unlinkSync(pcmPath);
        return reject(new Error('Suaranya kosong! Pastikan mic kamu nyala ya.'));
      }

      const ffmpeg = spawn(ffmpegPath, [
        '-f', 's16le',
        '-ar', '48000',
        '-ac', '2',
        '-i', pcmPath,
        '-b:a', '128k',
        mp3Path,
      ]);

      ffmpeg.on('close', (code) => {
        if (fs.existsSync(pcmPath)) fs.unlinkSync(pcmPath);

        if (code === 0 && fs.existsSync(mp3Path)) {
          resolve(mp3Path);
        } else {
          reject(new Error('Yah, gagal mengubah suara jadi MP3.'));
        }
      });
    });
  });
}

module.exports = { startRecording, stopRecording };