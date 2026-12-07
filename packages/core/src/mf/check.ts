import semver from "semver";
import type { Severity } from "../types";
import type { SharedEntry } from "./config";

/** What one federation peer (another host/remote) runs. */
export interface PeerData {
  name: string;
  /** shared package → version the peer ships. */
  versions: Map<string, string>;
  /** shared package → range the peer requires (from its mf-manifest). */
  required?: Map<string, string>;
  singleton?: Map<string, boolean>;
}

export interface MfProblem {
  peer: string;
  package: string;
  severity: Severity;
  problem: string;
}

const sevRank: Record<string, number> = { critical: 3, high: 2, medium: 1 };

/**
 * Compatibility of upgraded shared packages with the peers' versions.
 *  - singleton + different major, or strictVersion violated → critical
 *  - declared requiredVersion not satisfied by the peer (either direction)  → high
 *  - singleton + same major, different minor → medium
 * Only packages that changed in this upgrade are checked, so old drift is not blamed on the PR.
 * `installed` is the version that will ship in the app (head lockfile).
 */
export function checkFederation(input: { shared: SharedEntry[]; installed: Map<string, string>; changed: Set<string>; peers: PeerData[] }): { problems: MfProblem[]; notes: string[] } {
  const problems: MfProblem[] = [];
  const notes: string[] = [];
  for (const s of input.shared) {
    if (!input.changed.has(s.name)) continue;
    const mine = input.installed.get(s.name);
    if (!mine || !semver.valid(mine)) { notes.push(`Shared package ${s.name}: installed version unknown; federation compatibility not checked.`); continue; }
    for (const peer of input.peers) {
      const theirs = peer.versions.get(s.name);
      if (!theirs || !semver.valid(theirs)) { notes.push(`Peer ${peer.name} publishes no version for shared package ${s.name}; not checked.`); continue; }
      const singleton = !!s.singleton || !!peer.singleton?.get(s.name);
      const found: MfProblem[] = [];
      const add = (severity: Severity, problem: string) => found.push({ peer: peer.name, package: s.name, severity, problem });

      if (singleton && semver.major(mine) !== semver.major(theirs)) {
        add("critical", `singleton ${s.name}: this app ships ${mine}, ${peer.name} ships ${theirs} (different major); only one copy can be shared at runtime`);
      }
      if (s.strictVersion && s.requiredVersion && semver.validRange(s.requiredVersion) && !semver.satisfies(theirs, s.requiredVersion, { includePrerelease: true })) {
        add("critical", `strictVersion: ${peer.name} ships ${s.name}@${theirs}, which does not satisfy ${s.requiredVersion}; the shared module fails to load`);
      }
      if (s.requiredVersion && semver.validRange(s.requiredVersion) && !semver.satisfies(theirs, s.requiredVersion, { includePrerelease: true })) {
        add("high", `${peer.name} ships ${s.name}@${theirs}, outside this app's requiredVersion ${s.requiredVersion}`);
      }
      const theirRange = peer.required?.get(s.name);
      if (theirRange && semver.validRange(theirRange) && !semver.satisfies(mine, theirRange, { includePrerelease: true })) {
        add("high", `${peer.name} requires ${s.name} ${theirRange}; this app now ships ${mine}`);
      }
      if (singleton && semver.major(mine) === semver.major(theirs) && semver.minor(mine) !== semver.minor(theirs)) {
        add("medium", `singleton ${s.name}: minor drift (${mine} here, ${theirs} in ${peer.name}); the first loaded copy wins`);
      }
      if (found.length) {
        found.sort((a, b) => (sevRank[b.severity] ?? 0) - (sevRank[a.severity] ?? 0));
        problems.push({ ...found[0]!, problem: found.map((f) => f.problem).join("; ") });
      }
    }
  }
  return { problems, notes };
}
