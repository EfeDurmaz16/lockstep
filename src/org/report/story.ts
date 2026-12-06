// The one paragraph at the top of the judged report (design PR 10 sections 3.10 and 4.12): what an owner would want
// to hear first, built only from shown findings and facts, each sentence traceable to a fingerprint or a fact kind.
import type { JudgedReport } from "./model.js";

/**
 * The five fixed templates of design 4.12, in the order they are tried: 1 an input-lag head, 2 a deprecation with
 * callers, 3 shown findings concentrated in one surface, 4 nothing shown with at least 60 percent measured, 5 too
 * little could be read. Gate G10-08 reads which one was chosen.
 */
export type StoryTemplate = 1 | 2 | 3 | 4 | 5;

export interface Story {
  /** The template the paragraph was filled from. */
  template: StoryTemplate;
  paragraph: string;
  /** Fingerprints and fact kinds the paragraph rests on. */
  basedOn: string[];
}

export function buildStory(report: Pick<JudgedReport, "facts" | "findings" | "notJudged" | "checks" | "references">): Story {
  void report;
  throw new Error("PR 10 stage R not built: buildStory");
}
