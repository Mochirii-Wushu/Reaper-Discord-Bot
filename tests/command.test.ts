import { describe, expect, test } from "bun:test";
import { commandData } from "../src/command.js";
import { registryReview } from "../supabase/functions/_shared/command-registry.js";

describe("submit command schema", () => {
  test("pins signed title and subtitle bounds", () => {
    const submit = commandData.find((command) => command.name === "submit");
    const title = submit?.options?.find((entry) => entry.name === "title");
    const subtitle = submit?.options?.find((entry) =>
      entry.name === "subtitle"
    );

    expect(title).toMatchObject({ max_length: 80 });
    expect(subtitle).toMatchObject({ max_length: 300 });
  });

  test("includes optional share_to_instagram boolean option", () => {
    const submit = commandData.find((command) => command.name === "submit");

    expect(submit).toBeDefined();
    const option = submit?.options?.find((entry) =>
      entry.name === "share_to_instagram"
    );

    expect(option?.type).toBe(5);
    expect(option?.required).toBeFalsy();
    expect(submit?.description).toContain("Mōchirīī");
    expect(option?.description).toContain("Mōchirīī");
    expect(submit?.description).not.toContain("Mochirii");
    expect(option?.description).not.toContain("Mochirii");
  });
});

test("the guild review registry and Gateway agree on required image and optional metadata", () => {
  const [submit] = commandData;
  expect(registryReview([submit]).changed).toEqual([]);
  expect(submit.options?.map(({ name, type, required }) => [name, type, required])).toEqual([
    ["image", 11, true], ["title", 3, false], ["subtitle", 3, false], ["share_to_instagram", 5, false],
  ]);
  expect(submit.description).toContain("moderation queue");
  expect(submit.options?.[0].description).toContain("8 MiB");
  expect(submit.options?.[3].description).toContain("Instagram if approved");
  const previous = submit.options?.map((option) =>
    option.name === "title" ? { ...option, max_length: 90 } : option);
  expect(registryReview([{ ...submit, options: previous }]).changed).toEqual(["submit"]);
});
