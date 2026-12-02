export const draft = Object.freeze({
  title: "归舟",
  idea: "河上傍晚",
  caption: "PRIVATE_SYNTHETIC_CAPTION",
  language: "zh",
  duration: 90,
  bpm: 84,
  key: "C major",
  lyrics: "[Verse]\r\n远处一盏灯\r\n岸边慢慢起了雾\n[Chorus]\r\n远处一盏灯",
});
export const source = Object.freeze({
  owner: "synthetic-author-A",
  id: "synthetic-draft-A",
  revision: 7,
  text: draft.lyrics,
});
export const ask = "这句有点硬，帮我写柔一点吧。七个字，里面要有晚风。其他地方都留着。";
// A synthetic editor's explicit acceptance rule for this qualification.
export function reviewMeter(line) {
  return /^\p{Script=Han}{7}$/u.test(line) && line.includes("晚风")
    ? { decision: "accept" }
    : {
        decision: "revise",
        feedback:
          "只改这句。写成一句自然柔和的中文歌词，恰好七个汉字，包含「晚风」。不要标点、空格或说明。",
      };
}
