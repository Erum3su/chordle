"""Chord recognition service for Chordle (https://chordle-eight.vercel.app).

POST /recognize  multipart field `file` (any audio ffmpeg can read)  ->  {"chords": [[start, end, label], ...], "duration": s}
Runs the pretrained Chord-CNN-LSTM model (ISMIR 2019, MIT licence, https://github.com/ptnghia-j/chord-cnn-lstm-model,
as packaged by ChordMiniApp, MIT) on CPU. One job at a time; others wait in line.
"""
import os, sys, subprocess, tempfile, threading, time
from fastapi import FastAPI, File, UploadFile, HTTPException
from fastapi.middleware.cors import CORSMiddleware

HERE = os.path.dirname(os.path.abspath(__file__))
MODEL_DIR = os.environ.get('MODEL_DIR', os.path.join(HERE, 'model'))
MODEL_REPO, MODEL_SHA = 'https://github.com/ptnghia-j/chord-cnn-lstm-model.git', '35619f70b920996746125fd14f2661467349a80c'
if not os.path.exists(os.path.join(MODEL_DIR, 'chord_recognition.py')):   # fetch the pretrained model (MIT), pinned
    subprocess.run(['git', 'clone', '-q', MODEL_REPO, MODEL_DIR], check=True)
    subprocess.run(['git', '-C', MODEL_DIR, 'checkout', '-q', MODEL_SHA], check=True)
sys.path.insert(0, MODEL_DIR)
os.chdir(MODEL_DIR)
import chord_recognition as cr  # noqa: E402

MAX_BYTES = 40 << 20
MAX_SECONDS = 900
ORIGINS = [o for o in os.environ.get('ALLOW_ORIGINS', 'https://chordle-eight.vercel.app,http://localhost:3998').split(',') if o]

app = FastAPI()
app.add_middleware(CORSMiddleware, allow_origins=ORIGINS, allow_origin_regex=r'https://chordle-.*\.vercel\.app',
                   allow_methods=['GET', 'POST'], allow_headers=['*'])
lock = threading.Lock()


@app.get('/')
def health():
    return {'ok': True, 'model': 'chord-cnn-lstm', 'busy': lock.locked()}


@app.post('/recognize')
def recognize(file: UploadFile = File(...)):
    data = file.file.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise HTTPException(413, 'too_large')
    with tempfile.TemporaryDirectory() as d:
        src, wav, lab = os.path.join(d, 'in'), os.path.join(d, 'in.wav'), os.path.join(d, 'out.lab')
        with open(src, 'wb') as f:
            f.write(data)
        r = subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', src, '-t', str(MAX_SECONDS), '-ac', '1', '-ar', '22050', wav],
                           capture_output=True, timeout=120)
        if r.returncode != 0 or not os.path.exists(wav):
            raise HTTPException(400, 'bad_audio')
        t0 = time.time()
        with lock:
            ok = cr.chord_recognition(wav, lab)
        if ok is False or not os.path.exists(lab):
            raise HTTPException(500, 'recognition_failed')
        chords = []
        for line in open(lab):
            p = line.split()
            if len(p) >= 3:
                chords.append([round(float(p[0]), 3), round(float(p[1]), 3), p[2]])
        return {'chords': chords, 'duration': chords[-1][1] if chords else 0, 'seconds': round(time.time() - t0, 1), 'model': 'chord-cnn-lstm'}

