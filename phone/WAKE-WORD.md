# How he recognises his name on the phone

`wake-engine.js` runs in three steps. The first two (spectrogram and speech
embedding) are the models every [openWakeWord](https://github.com/dscripka/openWakeWord)
wake word shares. They are downloaded once from its release, checked against a
fixed fingerprint, and kept in `~/.jarvis/models`; they are CC BY-NC-SA 4.0, so
they are not in this repository.

The last step, `jarvis-word.bin`, was trained for this project. openWakeWord's
own "hey jarvis" never reached its usual threshold of 0.5 with either of the two
voices from Spain it was tried on.

- **Trained on** "Jarvis", "Hey Jarvis", "Oye Jarvis", "Hola Jarvis" and two
  Spanish-sounding spellings, by 41 synthetic voices (mostly Spanish), with
  echo, noise and other people talking; against similar words by the same voices
  and 10 hours of real Spanish speech from
  [FLEURS](https://arxiv.org/abs/2205.12446) (CC BY 4.0).
- **Checked on** 13 voices it never heard, among them two from Spain: 95 in 100
  calls noticed (98 for the two from Spain). In 3.4 hours of other people's
  continuous speech it woke by mistake 3 times.

Those voices are synthetic, so expect real rooms to do somewhat worse. `SURE` in
`wake-engine.js` is the knob: lower wakes more easily, higher makes fewer
mistakes.
