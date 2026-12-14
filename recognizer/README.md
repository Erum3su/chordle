# Chord recognition service

Small FastAPI service that runs the pretrained Chord-CNN-LSTM model (Jiang et al., ISMIR 2019, MIT licence,
https://github.com/ptnghia-j/chord-cnn-lstm-model, the copy used by ChordMiniApp, MIT) on CPU.
`songs.html` sends it the song's audio; if it is unreachable the page falls back to Essentia in the browser.

    POST /recognize   multipart field `file`  ->  {"chords": [[start, end, "C:maj"], ...]}

Deploy to Cloud Run (from Cloud Shell):

    git clone --depth 1 https://github.com/Erum3su/chordle && cd chordle/recognizer
    gcloud run deploy chordle-recog --source . --region europe-west1 --cpu 2 --memory 4Gi \
      --min-instances 0 --max-instances 1 --concurrency 4 --timeout 300 --allow-unauthenticated
