export const chatSoundsKey = 'virtue-crew:chat-sounds';
const lastSoundKey = 'virtue-crew:last-chat-sound';
const cooldownMs = 5000;

export function chatSoundsEnabled() {
  try {
    return localStorage.getItem(chatSoundsKey) !== 'off';
  } catch {
    return true;
  }
}

export function listenForChatSoundGestures() {
  let audio: AudioContext | undefined;
  let lastSoundAt = -Infinity;

  function unlock(event: Event) {
    if (!event.isTrusted) return;
    try {
      audio ??= new AudioContext();
      if (audio.state === 'suspended' || audio.state === 'interrupted') void audio.resume().catch(() => {});
    } catch {
      // Audio may be unavailable on this device.
    }
  }

  window.addEventListener('click', unlock, true);
  window.addEventListener('keydown', unlock, true);

  return {
    play() {
      // A gesture can unlock future messages. An arriving message never queues audio.
      if (audio?.state !== 'running' || !chatSoundsEnabled()) return;
      const now = Date.now();
      if (now >= lastSoundAt && now - lastSoundAt < cooldownMs) return;
      try {
        const lastDeviceSound = Number(localStorage.getItem(lastSoundKey));
        if (now >= lastDeviceSound && now - lastDeviceSound < cooldownMs) return;
      } catch {
        // The current tab still applies its cooldown when storage is unavailable.
      }
      try {
        const start = audio.currentTime;
        const end = start + 0.12;
        const tone = audio.createOscillator();
        const envelope = audio.createGain();
        tone.frequency.value = 560;
        envelope.gain.setValueAtTime(0.001, start);
        envelope.gain.exponentialRampToValueAtTime(0.045, start + 0.015);
        envelope.gain.exponentialRampToValueAtTime(0.001, end);
        tone.connect(envelope);
        envelope.connect(audio.destination);
        tone.onended = () => {
          tone.disconnect();
          envelope.disconnect();
        };
        tone.start();
        tone.stop(end);
        lastSoundAt = now;
        localStorage.setItem(lastSoundKey, String(now));
      } catch {
        // Playback or storage can become unavailable while the app is open.
      }
    },
    close() {
      window.removeEventListener('click', unlock, true);
      window.removeEventListener('keydown', unlock, true);
      if (audio && audio.state !== 'closed') void audio.close().catch(() => {});
    },
  };
}
