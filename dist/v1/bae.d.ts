/** Options for {@link BAE.create}. */
export interface BaeOptions {
  /** Sample rate of the AudioContext and of the engine. Default 44100. Ignored when `context` is given. */
  sampleRate?: number;
  /** MIDI voice limit, 1 to 60. Default 60. */
  maxVoices?: number;
  /** Where to fetch the engine from. Default "assets/bae.wasm" next to bae.js. */
  wasmUrl?: string;
  /** Where to load the worklet from. Default "bae-worklet.js" next to bae.js. */
  workletUrl?: string;
  /** Bank loaded at creation. Default: the bundled Nokia 3510 bank ("assets/minibae-nokia-3510.hsb" next to bae.js). Pass null to load none and call loadBank yourself. */
  bankUrl?: string | null;
  /** Use an existing context (for example an OfflineAudioContext) instead of creating one. */
  context?: BaseAudioContext;
  /** Node to connect to. Default: the context's destination. */
  destination?: AudioNode;
}

/** What {@link BaePlayer.inspectInstrument} returns: an instrument as the engine holds it after loading it from the bank. */
export interface BaeInstrumentInfo {
  /** The instrument asked for: 0 to 127 a melodic program, 128 + key a percussion sound. */
  instrument: number;
  /** The instrument actually used. Differs when the bank aliases this program to another. */
  usedInstrument: number;
  note: number;
  /** Set when the instrument uses different samples across the keyboard: which one covers `note`. */
  keySplit: { index: number; count: number; lowKey: number; highKey: number } | null;
  /** The sample: mono 16 bit, at `sampleRate`. */
  pcm: Int16Array;
  frames: number;
  sampleRate: number;
  /** Bit depth and channel count as stored in the bank. */
  bits: number;
  channels: number;
  baseKey: number;
  rootKey: number;
  loopStart: number;
  loopEnd: number;
  loops: boolean;
  pan: number;
  /** Low pass filter settings in the engine's own units. */
  filter: { frequency: number; resonance: number; amount: number };
  lfoCount: number;
  lfos: { periodMs: number; level: number; shape: number; destination: number }[];
  /** Volume envelope stages in order. Level is in the engine's units (8192 is the largest seen in the Nokia bank). For a "sustain" stage a negative level is a decay rate, not a level. */
  envelope: { kind: 'off' | 'ramp' | 'sustain' | 'end' | 'goto' | 'goto-conditional' | 'release'; level: number; timeMs: number }[];
}

/** Engine reverb types: 1 is none, 2 to 11 are the engine's rooms. */
export type BaeReverbType = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11;

export interface BaeEvents {
  /** About 20 times a second while a song plays. Both values are song time in milliseconds: position within the song at normal tempo, so the length does not change with tempo. */
  position: (ms: number, lengthMs: number) => void;
  /** With each position report, and while live notes sound: the loudest note volume per channel (16 values, 0 to 127, 0 = silent) and the number of active voices. Note volume as the engine tracks it, not a measured audio level. */
  levels: (levels: number[], voices: number) => void;
  /** The song reached its end. */
  ended: () => void;
  /** A command was rejected by the engine. The command's promise rejects with the same error. */
  error: (error: Error) => void;
}

export declare class BaePlayer {
  readonly context: BaseAudioContext;
  readonly node: AudioWorkletNode;
  /** Last reported position in milliseconds. */
  readonly position: number;
  /** Length of the loaded song in milliseconds, 0 if none. */
  readonly length: number;
  readonly playing: boolean;

  /** Creates the AudioContext, so call it from a user gesture (click, key press). */
  static create(options?: BaeOptions): Promise<BaePlayer>;

  /** Replaces the bank with another Beatnik .hsb bank. Unloads the current song. The data is copied. */
  loadBank(data: ArrayBuffer | ArrayBufferView): Promise<void>;
  /** Loads a MIDI or RMF file (detected). Resolves with the song length in milliseconds. Rejects if no bank is loaded. Mute, solo and transpose start fresh for each song. */
  loadSong(data: ArrayBuffer | ArrayBufferView): Promise<number>;

  /** Starts the loaded song from the beginning. Resumes the AudioContext if needed. */
  play(): Promise<void>;
  pause(): Promise<void>;
  resume(): Promise<void>;
  stop(): Promise<void>;
  seek(ms: number): Promise<void>;

  /** 0.1 to 10. 1 is normal speed, 2 is twice as fast. Kept when another song is loaded. */
  setTempo(factor: number): Promise<void>;
  setTranspose(semitones: number): Promise<void>;
  /** Channel 0 to 15. Channel 9 is percussion. */
  muteChannel(channel: number, on?: boolean): Promise<void>;
  soloChannel(channel: number, on?: boolean): Promise<void>;
  /** MIDI controller on the loaded song. Values 0 to 127. Useful ones: 7 = channel volume, 10 = pan (0 left, 64 centre, 127 right), 91 = reverb send, 93 = chorus send. The two sends only have an effect when setReverb is set to something other than 1 (none). */
  controlChange(channel: number, controller: number, value: number): Promise<void>;
  /** 1 to 60. Applies to notes started after the call. */
  setMaxVoices(voices: number): Promise<void>;
  /** Headroom: 1 (loudest) to 64 (quietest). 0 returns to the engine's automatic level at the next load or play. */
  setMixLevel(level: number): Promise<void>;
  setReverb(type: BaeReverbType): Promise<void>;

  /** Live notes. They work with or without a loaded song and are independent of play and stop. Rejects if the bank has no instrument for the note (for example a percussion key outside the kit: the Nokia bank has drum sounds on keys 35 to 87 only). */
  noteOn(channel: number, note: number, velocity?: number): Promise<void>;
  noteOff(channel: number, note: number): Promise<void>;
  /** Program 0 to 127 for live notes on a channel. */
  programChange(channel: number, program: number): Promise<void>;

  /** Stops all live notes. */
  allNotesOff(): Promise<void>;
  /** Read only look at an instrument of the loaded bank (0 to 127 a program, 128 + key a percussion sound). Resolves with null if the bank has no such instrument, or no sample for that note. */
  inspectInstrument(instrument: number, note?: number): Promise<BaeInstrumentInfo | null>;

  /** Returns a function that removes the listener. */
  on<K extends keyof BaeEvents>(event: K, listener: BaeEvents[K]): () => void;

  /** Disconnects, and closes the AudioContext if this player created it. Such a player also closes by itself when the page is left (pagehide). */
  close(): Promise<void>;
}

export declare const BAE: { create(options?: BaeOptions): Promise<BaePlayer> };
export default BAE;
