# The home page's film

What agents do in Gitnetix, how you keep control of them and what is free, in about 2 minutes, with a voice, music and captions. The home page shows it under its headline, in the page's language: `FILM` in `../src/components/Home.tsx`.

Everything is made here, on your computer:

- The voice is synthetic. Qwen3-TTS (Apache 2.0) speaks like `<language>/voice.wav`, which its VoiceDesign version invented from a description: a clear, warm and lively voice, as in an app's advert. Each language has its own, so that none has a foreign accent. They copy no real person.
- `sound/score.py` computes the music and the effects. Nothing to license.
- The screens are the real app on a sample shop, with scripted agents (`app/`). `picture/shop.js` draws the picture, the GIF and the video an agent shares there.
- The pictures are a web page that draws any second of the film (`picture/`).

## Make it

You need a Mac with Apple silicon (the voice model runs on MLX), about 10 GB of disk, Node 22 or later, Bun, Rust and [uv](https://docs.astral.sh/uv/).

```sh
./make.sh fr                  # every step
./make.sh fr sound picture    # only these
```

| Step | Makes | Run it again after changing |
| --- | --- | --- |
| `setup` | the tools, once | `requirements.txt` |
| `voice` | `voice.wav`, `timing.json`, `captions.vtt` | `narration.json` |
| `app` | `states/`, the app's screens | `sample.json`, the app |
| `sound` | `mix.wav` | the voice, a scene, `score.py` |
| `picture` | `pictures.mp4` | anything but the music |
| `publish` | the film, its captions and its poster in `../public/film/` | anything |

Work files go to `~/.cache/gitnetix-film/<language>`, or under `FILM_WORK` when it is set.

## Another language

1. Copy the three `.json` files of `fr/` to a folder named after the language's code in `src/i18n`, such as `it/`, and translate them. The rules are in `.claude/skills/translate/SKILL.md`.
   - `narration.json` is what the voice says. Keep every `[mark]` in the same order: the scenes and the music wait for them. Set `lang` and `ttsLang`, remove each `take`, and use `say` for the words the voice gets wrong: `say` at the top respells a word everywhere, and `say` in a line is that whole line as the voice must read it. `gaps` is the silence after each line, in seconds. A mark with `!` makes the voice wait for the beat there, and `!!` for the bar: end the words before it with a comma or a full stop. Add one where a picture needs more time than French gives it.
   - `titles.json` is the words on screen. `\n` starts a new line, and each list keeps its number of items. Most long titles shrink to fit. `plans` names features of the paid plans: take them from `../src/components/Pricing.tsx`.
   - `sample.json` is the sample shop: commits, tickets, and what people and agents write.
2. Give the language its voice: `it/voice.wav`, about 20 seconds of a native speaker, and `it/voice.txt`, the exact words it says. Run `./make.sh it setup`, write `voice.txt`, then invent a few voices with the Python of `~/.cache/gitnetix-film/venv` and keep the best one:

   ```python
   import mlx.core as mx, numpy as np, soundfile as sf
   from mlx_audio.tts.utils import load_model

   look = "Deep, warm adult male voice, native Italian speaker. Professional voice-over artist recording an app's advert: clear, confident and lively."
   model = load_model("mlx-community/Qwen3-TTS-12Hz-1.7B-VoiceDesign-bf16")
   for seed in (3, 5, 11, 13):
       mx.random.seed(seed)
       parts = list(model.generate_voice_design(text=open("it/voice.txt").read(), language="Italian", instruct=look))
       sf.write(f"/tmp/voice-{seed}.wav", np.concatenate([np.array(p.audio) for p in parts]), parts[0].sample_rate)
   ```

   The voices here were described in their own language. About one in six was good: most of the others were high-pitched, or said a name wrong.
3. Run `./make.sh it voice` and listen to `voice.wav` in the work folder. When a pause falls inside a sentence, or a word sounds wrong, keep another take. To try other takes of a line, run `SEEDS="60 61" ONLY=s3 ./make.sh it voice`. `"take": 61` in the line keeps one.
4. Run `./make.sh it app sound picture`. Look at `states/png/`, then at each second `picture` names at its end.
5. Run `./make.sh it publish`, watch the film from start to end, and give the language its length in `FILM`.

Each language adds about 15 MB to the site.

The title font, Antonio, has no Japanese or Chinese characters: `picture/film.css` gives those two Noto Sans (OFL). A language in another script needs its own font there and in the `setup` step.
