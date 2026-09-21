import { useRef, useState } from 'react';

type VoiceResult = { transcript: string };
type VoiceEvent = Event & { results: ArrayLike<ArrayLike<VoiceResult>>; resultIndex: number };
type VoiceRecognition = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onresult: ((event: VoiceEvent) => void) | null;
  onerror: ((event: Event & { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};
type VoiceConstructor = new () => VoiceRecognition;

export function VoiceCommandButton({ onTranscript, disabled = false }: { onTranscript: (text: string) => void; disabled?: boolean }) {
  const [listening, setListening] = useState(false);
  const [message, setMessage] = useState('');
  const recognition = useRef<VoiceRecognition | undefined>(undefined);

  async function toggle() {
    if (listening) { recognition.current?.stop(); return; }
    const api = window as Window & { SpeechRecognition?: VoiceConstructor; webkitSpeechRecognition?: VoiceConstructor };
    const Constructor = api.SpeechRecognition || api.webkitSpeechRecognition;
    if (!Constructor) { setMessage('Voice input is not available in this Chrome version.'); return; }
    if (navigator.mediaDevices?.getUserMedia) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach(track => track.stop());
      } catch (error) {
        const code = error instanceof DOMException ? error.name : '';
        setMessage(code === 'NotFoundError' ? 'No microphone was found. Connect one and try again.' : 'Chrome blocked the microphone. Allow it in Chrome Settings → Site settings → Microphone, then try again.');
        return;
      }
    }
    const instance = new Constructor();
    instance.lang = navigator.language || 'en-IN';
    instance.interimResults = false;
    instance.continuous = false;
    instance.maxAlternatives = 1;
    instance.onresult = event => {
      const parts: string[] = [];
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const alternative = event.results[i]?.[0];
        if (alternative?.transcript) parts.push(alternative.transcript);
      }
      const text = parts.join(' ').trim();
      if (text) onTranscript(text);
    };
    instance.onerror = event => {
      setListening(false);
      setMessage(event.error === 'not-allowed' ? 'Allow microphone access in Chrome to use voice input.' : 'Voice input could not be understood. Try again.');
    };
    instance.onend = () => { setListening(false); };
    recognition.current = instance;
    setMessage('');
    setListening(true);
    try { instance.start(); } catch { setListening(false); setMessage('Voice input is already active.'); }
  }

  return <span className="voice-command-control">
    <button type="button" className={`voice-command-button${listening ? ' listening' : ''}`} onClick={toggle} disabled={disabled} aria-label={listening ? 'Stop voice typing' : 'Voice type instruction'} title={listening ? 'Stop voice typing' : 'Voice type instruction'}>
      <span aria-hidden="true">{listening ? '■' : '●'}</span> {listening ? 'Listening…' : 'Voice type'}
    </button>
    {message && <span className="voice-command-message" role="status">{message}</span>}
  </span>;
}
