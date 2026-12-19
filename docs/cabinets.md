# Guitar cabinet recordings

Aurel uses three public-domain impulse responses from zoyd’s [650 Assorted Cabinet Impulses](https://musical-artifacts.com/artifacts/252), via [0xFX’s bundled cabinets and attribution](https://github.com/averagenative/0xFX/tree/5b248779c96dce6e64d0ed29cfa598014dc4d3c4/resources/ir/bundled).

| Amp | Recording | WAV in 0xFX |
| --- | --- | --- |
| Clean | Cambridge 1×12 | 1x12_open.wav |
| Overdrive | Worcester stack | 4x12_slant.wav |
| Distortion | Northbridge 4×12 | 4x12_straight.wav |

Each array in `src/renderer/src/audio/cabinets.json` contains the complete 44.1 kHz response, averaged across the two channels, multiplied by 32767 and rounded to signed integers. Aurel resamples these taps when the audio device or export runs at another rate. Guitar DI and Bass DI bypass the cabinet and amplifier.
