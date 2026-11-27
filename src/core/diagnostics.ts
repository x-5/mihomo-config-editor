import type { SourceDiagnostic } from './document';
import type { EntityKind } from './ir';
import type { Path } from './patch';
import type { Command } from './commands';

export interface DiagRef {
  kind: EntityKind | 'rule' | 'global';
  name: string;
  index?: number;
  path?: Path;
}

/** A diagnostic from the parser or the validator (plan section 3). */
export interface Diagnostic extends SourceDiagnostic {
  /** Entity the problem belongs to: a click opens its drawer. */
  ref?: DiagRef;
  /** Field inside the entity, dotted (e.g. reality-opts.public-key). */
  field?: string;
  /** AST path, used to find the line for the source pane. */
  path?: Path;
  /** One-click fix offered next to the diagnostic. */
  quickFix?: { label: string; command: Command };
}
