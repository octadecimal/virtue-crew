import { coordinateChatSound, inChatSoundCooldown, validChatSoundId } from './chat-sound-receipts';

export const chatSoundsKey = 'virtue-crew:chat-sounds';

export function chatSoundsEnabled() {
  try {
    return localStorage.getItem(chatSoundsKey) !== 'off';
  } catch {
    return true;
  }
}

function startTone(audio: AudioContext) {
  const start = audio.currentTime;
  const end = start + 0.19;
  const tone = audio.createOscillator();
  const envelope = audio.createGain();
  tone.frequency.value = 660;
  envelope.gain.setValueAtTime(0.001, start);
  envelope.gain.exponentialRampToValueAtTime(0.14, start + 0.022);
  envelope.gain.exponentialRampToValueAtTime(0.001, end);
  tone.connect(envelope);
  envelope.connect(audio.destination);
  tone.addEventListener('ended', () => {
    tone.disconnect();
    envelope.disconnect();
  }, { once: true });
  tone.start();
  tone.stop(end);
  return tone;
}

export async function previewChatSound() {
  const audio = new AudioContext();
  // Web Audio may leave resume pending when the browser declines to start it.
  const timeout = AbortSignal.timeout(1000);
  const blocked = () => { void audio.close().catch(() => {}); };
  timeout.addEventListener('abort', blocked);
  try {
    await audio.resume();
    startTone(audio).addEventListener('ended', blocked, { once: true });
  } catch (error) {
    blocked();
    throw error;
  } finally {
    timeout.removeEventListener('abort', blocked);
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
    play(memberId: number, soundId: string, live: () => boolean) {
      const ready = () => audio?.state === 'running' && chatSoundsEnabled() && live();
      // A gesture unlocks future messages. Incoming messages never start or resume the context.
      if (!ready() || !validChatSoundId(soundId)) return;
      const play = (coolingDown: boolean) => {
        if (!ready() || !audio) return false;
        if (coolingDown || inChatSoundCooldown(Date.now(), lastSoundAt)) return true;
        try {
          startTone(audio);
          lastSoundAt = Date.now();
          return true;
        } catch {
          return false;
        }
      };
      void coordinateChatSound(memberId, soundId, play).catch(() => {
        // shortcut: when storage is unavailable, only the focused tab plays and push keeps system defaults.
        if (document.hasFocus() && document.visibilityState === 'visible') play(false);
      });
    },
    close() {
      window.removeEventListener('click', unlock, true);
      window.removeEventListener('keydown', unlock, true);
      if (audio && audio.state !== 'closed') void audio.close().catch(() => {});
      audio = undefined;
    },
  };
}
