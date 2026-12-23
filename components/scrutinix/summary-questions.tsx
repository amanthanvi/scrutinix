"use client";

import { useId, useState } from "react";

import { Chevron } from "@/components/ui/icons";

import { cellNames } from "@/components/scrutinix/signal-cell";
import { cellNumber } from "@/components/scrutinix/signal-strip";
import {
  PENDING_ANSWER,
  PLACEHOLDER_SHAPE,
  sourcesLabel,
  type SummaryQuestion,
  type SummaryQuestionId,
} from "@/lib/domain/summary-questions";
import type { SignalName } from "@/lib/domain/types";

/** Focus target for a strip cell activated in Summary. */
export function questionHeadingId(id: SummaryQuestionId): string {
  return `sx-question-${id}`;
}

function spokenSources(names: readonly SignalName[]) {
  return `${sourcesLabel(names.length)}: ${names.map((name) => cellNames[name]).join(", ")}`;
}

/** A citation carries its check name for reading, copying and speech. */
function QuestionSources({
  names,
  scored,
}: {
  names: readonly SignalName[];
  scored?: ReadonlySet<SignalName>;
}) {
  return (
    <p className="sx-sources">
      <span className="sr-only">{spokenSources(names)}</span>
      <span aria-hidden="true" className="select-none">
        {names.map((name) => (
          <span key={name} className="inline-flex items-center gap-1.5">
            <span
              className="sx-tag"
              data-contributes={scored?.has(name) || undefined}
            >
              {cellNumber(name)}
            </span>
            {cellNames[name]}
          </span>
        ))}
      </span>
    </p>
  );
}

function QuestionRow({
  question,
  scored,
}: {
  question: SummaryQuestion;
  scored?: ReadonlySet<SignalName>;
}) {
  const [open, setOpen] = useState(false);
  const explanationId = useId();
  const pending = question.state === "pending";
  return (
    <li
      data-question={question.id}
      aria-busy={pending || undefined}
      className="sx-enter sx-question wrap-anywhere"
    >
      <h4 id={questionHeadingId(question.id)} tabIndex={-1}>
        {pending ? (
          question.question
        ) : (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={explanationId}
            onClick={() => setOpen(!open)}
          >
            {question.question}
            <Chevron />
          </button>
        )}
      </h4>
      <div className="sx-answer">
        {pending ? (
          <div className="grid">
            <span className="sr-only">{spokenSources(question.sources)}</span>
            <p
              aria-hidden="true"
              data-stand-in={PLACEHOLDER_SHAPE[question.id]}
              className="invisible col-start-1 row-start-1 before:content-[attr(data-stand-in)]"
            />
            <p className="col-start-1 row-start-1 text-[var(--sx-text-soft)]">
              {PENDING_ANSWER}
            </p>
          </div>
        ) : (
          <>
            <p>{question.answer}</p>
            <div
              id={explanationId}
              hidden={!open}
              className="mt-2 space-y-2 text-[var(--sx-text-muted)]"
            >
              {question.detail ? <p>{question.detail}</p> : null}
              <p>{question.why}</p>
              {question.disagreement ? <p>{question.disagreement}</p> : null}
              <QuestionSources names={question.sources} scored={scored} />
            </div>
          </>
        )}
      </div>
    </li>
  );
}

export function SummaryQuestionList({
  questions,
  scored,
}: {
  questions: readonly SummaryQuestion[];
  scored?: ReadonlySet<SignalName>;
}) {
  return (
    // role="list": Safari reads an unstyled list as a plain group.
    <ul
      role="list"
      aria-label="Questions"
      className="divide-y divide-[var(--sx-border)] border-b border-[var(--sx-border)]"
    >
      {questions.map((question) => (
        <QuestionRow key={question.id} question={question} scored={scored} />
      ))}
    </ul>
  );
}
