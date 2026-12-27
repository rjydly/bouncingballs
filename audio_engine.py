"""Banda sonora estèreo dels modes nous: instruments sintetitzats, panorama i reverberació.

Els simuladors envien events {time, midi, inst, vel, pan}; aquí es converteixen en notes.
"""
import wave
from functools import lru_cache

import numpy as np

SR = 44100
_noise = np.random.default_rng(7)


def _t(seconds):
    return np.arange(int(seconds * SR)) / SR


@lru_cache(maxsize=None)
def _tone(inst, midi):
    f = 440.0 * 2 ** ((midi - 69) / 12)
    if inst == "marimba":
        t = _t(0.9)
        y = np.sin(2 * np.pi * f * t) * np.exp(-6.5 * t) + 0.35 * np.sin(2 * np.pi * 3.93 * f * t) * np.exp(-22 * t)
        y += 0.10 * np.sin(2 * np.pi * 9.2 * f * t) * np.exp(-60 * t)
    elif inst == "kalimba":
        t = _t(1.3)
        y = np.sin(2 * np.pi * f * t) * np.exp(-4 * t) + 0.22 * np.sin(2 * np.pi * 5.4 * f * t) * np.exp(-26 * t)
        y += 0.25 * np.sin(2 * np.pi * 2 * f * t) * np.exp(-7 * t)
    elif inst == "bell":
        t = _t(2.2)
        y = np.sin(2 * np.pi * f * t + 1.6 * np.exp(-5 * t) * np.sin(2 * np.pi * 3.5 * f * t)) * np.exp(-2.6 * t)
        y += 0.3 * np.sin(2 * np.pi * 2.0 * f * t) * np.exp(-4 * t)
    elif inst == "pluck":  # Karplus-Strong
        n, period = int(1.4 * SR), max(2, int(SR / f))
        buf = _noise.uniform(-1, 1, period)
        y = np.empty(n)
        for start in range(0, n, period):
            m = min(period, n - start)
            y[start:start + m] = buf[:m]
            buf = 0.4985 * (buf + np.roll(buf, -1))
        y *= np.exp(-1.6 * _t(1.4)[:n])
    elif inst == "bass":
        t = _t(0.9)
        y = np.tanh(1.8 * np.sin(2 * np.pi * f * t)) * np.exp(-3.8 * t)
    elif inst == "boom":
        t = _t(1.6)
        y = np.sin(2 * np.pi * (42 * t + 11 * (1 - np.exp(-14 * t)))) * np.exp(-3 * t) * 1.5
        y += _noise.uniform(-1, 1, len(t)) * np.exp(-24 * t) * 0.3
    elif inst == "shatter":
        t = _t(0.5)
        y = np.diff(_noise.uniform(-1, 1, len(t) + 1)) * np.exp(-13 * t) * 0.5
        for k in (2637, 3520, 4699, 6272):
            y += 0.12 * np.sin(2 * np.pi * k * t + k) * np.exp(-11 * t)
    elif inst == "thud":  # cop sec i greu
        t = _t(0.35)
        y = np.sin(2 * np.pi * (f / 2 * t + 2.2 * (1 - np.exp(-40 * t)))) * np.exp(-13 * t) * 1.3
        y += _noise.uniform(-1, 1, len(t)) * np.exp(-90 * t) * 0.4
    elif inst == "clank":  # metall contra metall
        t = _t(0.45)
        y = np.sin(2 * np.pi * (70 * t + 1.6 * (1 - np.exp(-45 * t)))) * np.exp(-15 * t) * 1.2
        for k, a in ((523, 0.16), (1187, 0.2), (1931, 0.13), (3170, 0.08)):
            y += a * np.sin(2 * np.pi * k * t + k) * np.exp(-(12 + k / 160) * t)
        y += _noise.uniform(-1, 1, len(t)) * np.exp(-120 * t) * 0.5
    elif inst == "bite":  # mossegada: dos clacs de dents molt junts
        t = _t(0.32)
        y = np.sin(2 * np.pi * (95 * t + 1.4 * (1 - np.exp(-55 * t)))) * np.exp(-17 * t) * 1.2
        for d in (0.0, 0.028):
            u = np.maximum(0, t - d)
            y += (t >= d) * np.exp(-85 * u) * (_noise.uniform(-1, 1, len(t)) * 0.45 + 0.4 * np.sin(2 * np.pi * 1450 * u))
    elif inst == "warp":  # xucla i esclata
        t = _t(0.7)
        y = np.sin(2 * np.pi * (45 * t + 6 * np.exp(-9 * t))) * np.exp(-6 * t) * 1.4
        y += 0.25 * np.sin(2 * np.pi * (900 * t - 700 * t ** 2)) * np.exp(-14 * t)
    else:
        raise ValueError(f"Instrument desconegut: {inst}")
    attack = min(len(y), int(0.002 * SR))
    y[:attack] *= np.linspace(0, 1, attack)
    release = min(len(y), int(0.03 * SR))
    y[-release:] *= np.linspace(1, 0, release)
    return y.astype(np.float32)


def _long_tone(inst, midi, seconds):
    """Sons que han de durar un temps concret: coixí de fons i pujada de tensió."""
    f, t = 440.0 * 2 ** ((midi - 69) / 12), _t(seconds)
    if inst == "drone":
        y = sum(np.sin(2 * np.pi * f * h * t + h) / h ** 1.4 for h in (1, 1.004, 2, 2.01, 3, 4))
        return (y * (0.16 + 0.04 * np.sin(2 * np.pi * 0.2 * t))).astype(np.float32)
    u = t / seconds  # riser
    y = np.sin(2 * np.pi * np.cumsum(f * 2 ** (3 * u ** 1.5)) / SR) * 0.4 + np.diff(_noise.uniform(-1, 1, len(t) + 1)) * 0.25
    y *= u ** 2 * (0.75 + 0.25 * np.sin(2 * np.pi * np.cumsum(6 + 22 * u) / SR))
    y[-int(0.01 * SR):] *= np.linspace(1, 0, int(0.01 * SR))
    return y.astype(np.float32)


def _reverb(dry, seconds=1.7, wet=0.20):
    rng = np.random.default_rng(3)
    t = _t(seconds)
    n = len(dry) + len(t)
    size = 1 << (n - 1).bit_length()
    out = dry.copy()
    for ch in range(2):
        ir = rng.standard_normal(len(t)) * np.exp(-3.6 * t)
        ir = np.convolve(ir, np.ones(6) / 6, "same")  # suavitza els aguts
        ir /= np.sqrt(np.sum(ir ** 2))
        conv = np.fft.irfft(np.fft.rfft(dry[:, ch], size) * np.fft.rfft(ir, size), size)
        out[:, ch] += wet * conv[: len(dry)]
    return out


def synthesize(events, duration, tts_audio=None, output_wav="audio.wav"):
    total = int(duration * SR)
    mix = np.zeros((total, 2), dtype=np.float32)
    for ev in events:
        start = int(ev["time"] * SR)
        if start >= total:
            continue
        inst, midi = ev.get("inst", "marimba"), int(ev["midi"])
        if inst in ("drone", "riser"):
            tone = _long_tone(inst, midi, ev.get("dur") or duration)
        else:
            tone = _tone(inst, midi)
        n = min(len(tone), total - start)
        angle = (ev.get("pan", 0.0) + 1) * np.pi / 4  # panorama de potència constant
        vel = min(1.2, ev.get("vel", 0.8)) * 0.35
        mix[start:start + n, 0] += tone[:n] * vel * np.cos(angle)
        mix[start:start + n, 1] += tone[:n] * vel * np.sin(angle)
    mix = _reverb(mix)

    # Compressor senzill: iguala passatges amb molts rebots i passatges amb pocs
    win = int(0.05 * SR)
    level = np.sqrt(np.convolve(np.mean(mix ** 2, axis=1), np.ones(win) / win, "same") + 1e-9)
    mix *= np.minimum(1.0, (0.16 / np.maximum(level, 1e-6)) ** 0.6)[:, None]

    # Mateix nivell mitjà a tots els modes abans de limitar: evita saturar els més densos
    mix *= 0.12 / (np.sqrt(np.mean(mix ** 2)) + 1e-6)

    if tts_audio is not None and len(tts_audio):
        start = int(0.15 * SR)
        n = min(len(tts_audio), total - start)
        duck = np.ones(total, dtype=np.float32)
        duck[start:start + n] = 0.4
        ramp = int(0.12 * SR)
        mix *= np.convolve(np.pad(duck, ramp, "edge"), np.ones(ramp) / ramp, "same")[ramp:-ramp, None]
        mix[start:start + n] += tts_audio[:n, None] * 0.75

    mix = np.tanh(mix)
    fade = min(total, int(0.25 * SR))
    mix[-fade:] *= np.linspace(1, 0, fade)[:, None]
    peak = float(np.max(np.abs(mix))) or 1.0
    with wave.open(output_wav, "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(SR)
        wf.writeframes((mix / peak * 31000).astype("<i2").tobytes())
