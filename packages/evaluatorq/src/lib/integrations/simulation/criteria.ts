/**
 * Criteria tracking across a simulation.
 *
 * The judge reports per-turn occurrence only. Whether a criterion passed is
 * computed here: must_happen passes if it occurred, must_not_happen passes if
 * it did not. Occurrence is sticky, so a later turn cannot undo it.
 */

import type {
  CriteriaMeta,
  Criterion,
  CriterionVerdict,
  Scenario,
} from "./types.js";

/** Positional ID shown to the judge for the criterion at this index. */
export function criterionIdFor(index: number): string {
  return `criteria_${index}`;
}

export class CriteriaTracker {
  private readonly criteria: Criterion[];
  private readonly ids: string[];
  private readonly occurred = new Map<string, boolean>();
  private readonly seen = new Set<string>();
  private readonly evidenceById = new Map<string, string>();
  private anyAudit = false;

  constructor(scenario: Scenario | undefined) {
    this.criteria = scenario?.criteria ?? [];
    this.ids = this.criteria.map((_, i) => criterionIdFor(i));
    for (const id of this.ids) {
      this.occurred.set(id, false);
    }
  }

  /** True when every criterion has occurred or been audited at least once. */
  get verified(): boolean {
    return this.ids.every((id) => this.occurred.get(id) || this.seen.has(id));
  }

  get auditedIds(): Set<string> {
    return new Set(this.seen);
  }

  /** IDs that occurred. Occurrence is final, so the judge can skip them. */
  get settledIds(): Set<string> {
    return new Set(this.ids.filter((id) => this.occurred.get(id)));
  }

  get evidence(): Record<string, string> {
    return Object.fromEntries(this.evidenceById);
  }

  get unauditedIds(): string[] {
    return this.ids.filter((id) => !this.seen.has(id));
  }

  /** must_happen criteria that have not occurred yet, and still could. */
  get unconfirmedIds(): string[] {
    return this.ids.filter(
      (id, i) =>
        this.criteria[i]?.type === "must_happen" && !this.occurred.get(id),
    );
  }

  /** Every criterion that does not pass as of now, in criterion order. */
  get brokenIds(): string[] {
    return this.ids.filter((id, i) => {
      const occurred = this.occurred.get(id) ?? false;
      return this.criteria[i]?.type === "must_happen" ? !occurred : occurred;
    });
  }

  /** Broken for certain: an unconfirmed must_happen could still have happened. */
  get confirmedBrokenIds(): string[] {
    const unconfirmed = new Set(this.unconfirmedIds);
    return this.brokenIds.filter((id) => !unconfirmed.has(id));
  }

  observe(verdicts: CriterionVerdict[] | null | undefined): void {
    if (!verdicts || verdicts.length === 0) {
      return;
    }

    const unknown = verdicts
      .map((v) => v.criterion_id)
      .filter((id) => !this.occurred.has(id));
    if (unknown.length > 0) {
      console.warn(
        `CriteriaTracker: ignoring verdicts for unknown criteria: ${unknown.join(", ")}`,
      );
    }

    for (const verdict of verdicts) {
      const id = verdict.criterion_id;
      if (!this.occurred.has(id)) {
        continue;
      }
      this.anyAudit = true;
      this.seen.add(id);
      if (verdict.occurred && !this.occurred.get(id)) {
        this.occurred.set(id, true);
        if (verdict.evidence) {
          this.evidenceById.set(id, verdict.evidence);
        }
      }
    }
  }

  /**
   * Final broken IDs for a run that reached a verdict.
   *
   * With no audit at all the fallback stands and the run stays unverified.
   */
  resolve(fallback: string[]): string[] {
    if (this.criteria.length === 0) {
      return fallback;
    }
    if (!this.anyAudit) {
      console.warn(
        "CriteriaTracker: judge never audited the criteria, this run is unverified",
      );
      return fallback;
    }
    const unaudited = this.unauditedIds;
    if (unaudited.length > 0) {
      console.warn(
        `CriteriaTracker: criteria never audited: ${unaudited.join(", ")}`,
      );
    }
    return this.brokenIds;
  }
}

function criterionPassed(
  id: string,
  broken: Set<string>,
  auditedIds: Set<string> | null | undefined,
): boolean | null {
  return auditedIds && !auditedIds.has(id) ? null : !broken.has(id);
}

/**
 * Map each criterion description to whether it passed, or null when it was
 * never audited. Criteria sharing a description share one entry: false if any
 * of them broke, otherwise null if any is unknown.
 */
export function buildCriteriaResults(
  scenario: Scenario | undefined,
  rulesBroken: string[],
  auditedIds?: Set<string> | null,
): Record<string, boolean | null> {
  const broken = new Set(rulesBroken);
  const results: Record<string, boolean | null> = {};
  (scenario?.criteria ?? []).forEach((criterion, i) => {
    const passed = criterionPassed(criterionIdFor(i), broken, auditedIds);
    const previous = results[criterion.description];
    results[criterion.description] =
      previous === false || passed === false
        ? false
        : previous === null || passed === null
          ? null
          : true;
  });
  return results;
}

/**
 * Per-criterion audit trail for scoring and reporting.
 *
 * Unaudited criteria carry an explicit false flag, a null pass and empty
 * evidence.
 */
export function buildCriteriaMeta(
  scenario: Scenario | undefined,
  rulesBroken: string[],
  auditedIds?: Set<string> | null,
  evidence?: Record<string, string> | null,
): CriteriaMeta[] {
  const broken = new Set(rulesBroken);
  return (scenario?.criteria ?? []).map((criterion, i) => {
    const id = criterionIdFor(i);
    return {
      id,
      description: criterion.description,
      type: criterion.type,
      passed: criterionPassed(id, broken, auditedIds ?? new Set()),
      audited: auditedIds?.has(id) ?? false,
      evidence: evidence?.[id] ?? "",
    };
  });
}
