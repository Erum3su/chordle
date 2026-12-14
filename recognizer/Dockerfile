# Chord recognition service for Chordle: Chord-CNN-LSTM (ISMIR 2019, MIT) on CPU behind a small FastAPI app.
FROM python:3.13-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg git && rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir torch==2.15.0 --index-url https://download.pytorch.org/whl/cpu
RUN pip install --no-cache-dir librosa==1.0.1 numpy==2.5.5 scipy==1.18.1 h5py==3.16.0 mir_eval==0.8.2 pretty_midi==0.2.11.post0 \
    joblib==1.6.0 scikit-learn==1.10.0 jams==0.3.5 pumpp==0.6.0 pydub==0.25.1 audioop-lts==0.2.2 matplotlib==3.11.2 \
    soundfile==0.14.0 fastapi==0.168.0 uvicorn==0.56.0 python-multipart==0.0.34
RUN git clone https://github.com/ptnghia-j/chord-cnn-lstm-model.git /app/model \
    && cd /app/model && git checkout 35619f70b920996746125fd14f2661467349a80c && rm -rf .git
COPY app.py /app/app.py
RUN useradd -m -u 1000 user && chown -R user /app
USER user
ENV HOME=/home/user MODEL_DIR=/app/model PYTHONUNBUFFERED=1
WORKDIR /app
CMD exec uvicorn app:app --host 0.0.0.0 --port ${PORT:-8080}
