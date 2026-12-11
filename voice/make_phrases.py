#!/usr/bin/env python3
"""Record AcornMaps' stock phrases with Piper → src/voice/phrases.bin + phrases.json.

    voice/_work/venv/bin/python voice/make_phrases.py

The phrases are Navigator's (navigator/build/voice/build_voice.py) without the ones that lead into a
road or town name ("turn left onto …"): AcornMaps has no street names, so Navigator's Voice falls back to
"in half a mile, turn left". Voice: Piper ljspeech (high), trained on the LJ Speech dataset (public
domain), so the recordings can ship in a store app with ads. Each clip: Piper → WAV → afconvert →
ADTS AAC mono 32 kbit/s, the format Navigator's player already plays.

Setup (once): python3.13 -m venv voice/_work/venv && voice/_work/venv/bin/pip install piper-tts;
the model files go in voice/_work/ (en_US-ljspeech-high.onnx + .onnx.json from huggingface.co/rhasspy/piper-voices).
"""
import json
import os
import subprocess
import sys
import wave

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
WORK = os.path.join(HERE, '_work')
OUT = os.path.join(ROOT, 'src', 'voice')
MODEL = os.path.join(WORK, 'en_US-ljspeech-high.onnx')
sys.path.insert(0, os.path.join(ROOT, '..', 'navigator', 'build', 'voice'))
sys.path.insert(0, HERE)            # the public repository keeps a copy of build_voice.py next to this file
import build_voice as bv  # noqa: E402


def phrases():
    """Navigator's phrase list minus everything that needs a name after it."""
    lead_in = {f'{v} {c}' for v in bv.VERBS for c in bv.CONNS if c}
    out = []
    for p in bv.phrases():
        body = p.split(', ', 1)[-1]
        if body.startswith('then '):
            body = body[5:]
        if body in lead_in:
            continue                               # "turn left onto" + a name we don't have
        if p in ('you have arrived at', 'starting route to', 'on the left toward', 'on the right toward') or \
                p.endswith(', take') or p in ('take', 'then take', 'on the left', 'on the right'):
            # name / exit-number lead-ins; "starting route to" + "your destination" is kept below
            if p != 'starting route to':
                continue
        out.append(p)
    return out


def spoken(text):
    """What Piper is given: capitalised, ending in a full stop; numbers it reads well already."""
    t = text[0].upper() + text[1:]
    return t if t.endswith(('.', '!', '?')) else t + '.'


def main():
    from piper import PiperVoice, SynthesisConfig
    voice = PiperVoice.load(MODEL)
    cfg = SynthesisConfig(length_scale=1.0, noise_scale=0.6, noise_w_scale=0.7)
    texts = phrases()
    cache = os.path.join(WORK, 'clips')
    os.makedirs(cache, exist_ok=True)
    os.makedirs(OUT, exist_ok=True)
    clips, index, blob = [], {}, bytearray()
    for i, text in enumerate(texts):
        key = __import__('hashlib').sha1(f'{text}|ljspeech-high|v1'.encode()).hexdigest()[:16]
        aac = os.path.join(cache, key + '.aac')
        if not os.path.exists(aac):
            wav = os.path.join(cache, key + '.wav')
            with wave.open(wav, 'wb') as wf:
                voice.synthesize_wav(spoken(text), wf, syn_config=cfg)
            subprocess.run(['afconvert', '-f', 'adts', '-d', 'aac', '-b', '32000', '-c', '1', wav, aac], check=True)
            os.remove(wav)
        data = open(aac, 'rb').read()
        index[text] = len(clips)
        clips.append([len(blob), len(data)])
        blob += data
        if i % 50 == 0:
            print(f'{i}/{len(texts)} {text}', flush=True)
    open(os.path.join(OUT, 'phrases.bin'), 'wb').write(blob)
    json.dump({'version': 1, 'voice': 'Piper ljspeech (high), public domain dataset', 'phrases': index, 'clips': clips},
              open(os.path.join(OUT, 'phrases.json'), 'w'), separators=(',', ':'))
    print(f'{len(texts)} phrases, {len(blob):,} bytes')


if __name__ == '__main__':
    main()
