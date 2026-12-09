// Renders the automated speaker's lines (tests/robot/clips/*.ogg) with OpenAI's
// text-to-speech, in a voice that isn't the partner's. Run once when the lines
// change; the clips are committed so the robot needs no key to speak.
//
//   OPENAI_API_KEY=... node tests/robot/make-clips.mjs [names...]
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const out = join(dirname(fileURLToPath(import.meta.url)), "clips");
mkdirSync(out, { recursive: true });

const SPEAKER = "cedar";
const HOW = "Speak naturally at a normal conversational pace, like someone rehearsing a short pitch to a neighbourhood council. Keep pauses between sentences short.";

/** name → [text, voice?]. The echo is the partner's own voice, as a mic would pick it up from speakers. */
export const LINES = {
  hello: ["Hi, can you hear me? Okay, I'm ready."],
  loosen1: ["Pretty good, thanks. I'm getting ready to pitch a community garden to the neighbourhood council tonight."],
  loosen2: ["It's the empty lot at Elm and Third. Right now it's just gravel and a chain-link fence, and it's been like that for years."],
  loosen3: ["A little nervous, honestly, but mostly excited. A lot of families have been asking for something like this."],
  loosen4: ["Probably the funding. People always want to know who pays for it and who looks after it."],
  speed1: ["The water hookup."],
  speed2: ["About sixty families."],
  speed3: ["The volunteer rota."],
  speed4: ["Twelve thousand dollars."],
  speed5: ["Mostly on weekends."],
  speed6: ["Forty raised beds."],
  sprint: ["Apples, bananas, carrots, tomatoes, lettuce, peppers, pears, grapes, onions, beans, peas, potatoes, spinach, cucumbers, strawberries, plums."],
  pitch1: ["Thanks for having me. I'm here about the empty lot at Elm and Third. Right now it's gravel and a chain-link fence."],
  pitch2: ["We want to turn it into a community garden: forty raised beds for about sixty families. A twelve-thousand-dollar neighbourhood grant covers the build, and water comes from the hydrant hookup that's already on the lot. So all we're asking for is a five-year lease. And that's the pitch."],
  opening: ["Thanks for having me. We want to turn the empty lot at Elm and Third into a community garden. Right now it's just gravel and a chain-link fence. It would hold forty raised beds for about sixty families. A neighbourhood grant pays for the build, water comes from the hydrant that's already there, and a volunteer rota looks after it. That's the gist."],
  long: ["The short answer is that the people who'll use it most live within a ten-minute walk. And that ties into the worry we hear most, which is parking. Most of the gardeners will walk, so we expect maybe five or six cars on a busy Saturday, and the street already has twenty spaces that sit empty on weekends. We'll put a bike rack by the gate, too. On noise, weekend work starts after nine, power tools only on the first Saturday of the month, and the volunteer lead posts the schedule on the gate. On upkeep, every family with a bed signs up for two weekends a year, and each season has a lead who checks the rota. And if a bed sits empty for a month, the next family on the waiting list gets it, so nothing goes to weeds."],
  short1: ["The hydrant hookup is already on the lot, so water costs us almost nothing beyond the meter fee."],
  short2: ["We'd start with a spring planting day, and the first beds would be ready by May."],
  short3: ["The grant covers lumber, soil and the fence repair. Volunteers do the building."],
  short4: ["Mostly families from the two apartment blocks on Elm. A few already grow things on their balconies."],
  lock1: ["Three things. It costs the city almost nothing, because the grant covers the build."],
  lock2: ["Sixty families get a garden, and the lot stops being an eyesore."],
  lock3: ["And we already have the volunteers to look after it, so it won't be left to weeds."],
  echo: ["So, tell me", "marin"],
};

const only = process.argv.slice(2);
for (const [name, [text, voice]] of Object.entries(LINES)) {
  if (only.length ? !only.includes(name) : existsSync(join(out, `${name}.ogg`))) continue;
  const r = await fetch("https://api.openai.com/v1/audio/speech", {
    method: "POST",
    headers: { authorization: `Bearer ${process.env.OPENAI_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({ model: "gpt-4o-mini-tts", voice: voice ?? SPEAKER, input: text, instructions: voice ? undefined : HOW, response_format: "opus" }),
  });
  if (!r.ok) throw new Error(`${name}: ${r.status} ${await r.text()}`);
  writeFileSync(join(out, `${name}.ogg`), Buffer.from(await r.arrayBuffer()));
  console.log(`wrote ${name}.ogg`);
}
