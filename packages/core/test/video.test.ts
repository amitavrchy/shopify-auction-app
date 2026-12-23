import { expect, it } from "vitest";
import { parseVideo } from "../src/index.ts";

it.each([
  ["https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=3", { kind: "youtube", id: "dQw4w9WgXcQ" }],
  ["https://youtu.be/dQw4w9WgXcQ", { kind: "youtube", id: "dQw4w9WgXcQ" }],
  ["https://youtube.com/live/dQw4w9WgXcQ?feature=share", { kind: "youtube", id: "dQw4w9WgXcQ" }],
  ["https://www.twitch.tv/cardshop", { kind: "twitch-channel", id: "cardshop" }],
  ["https://www.twitch.tv/videos/123456", { kind: "twitch-video", id: "123456" }],
  ["http://youtu.be/dQw4w9WgXcQ", null], ["https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ", null],
  ['https://youtu.be/"onload=x', null], ["https://twitch.tv/a/b", null], ["https://youtube.com/@shop", null], ["nonsense", null],
])("reads %s", (address, video) => {
  expect(parseVideo(address)).toEqual(video);
});
