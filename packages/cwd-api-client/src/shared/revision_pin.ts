import type { DeploymentRevisionSelector } from '@noemata/cwd/deployment/revision';

/**
 * The revision of the deployment that the browser reads. Its selector is
 * `latest` until {@link RevisionPin.adopt} or {@link RevisionPin.move} sets a
 * revision id. Every file-layer request sends the selector. For a pinned
 * revision, the server lists and reads that revision without reading the head.
 */
export class RevisionPin {
  private id: string | null = null;
  private readonly onChange: (revision: string) => void;

  /** `onChange` is called with each revision id the pin moves to. */
  constructor(onChange: (revision: string) => void) {
    this.onChange = onChange;
  }

  selector(): DeploymentRevisionSelector {
    return this.id === null ? 'latest' : { pinned: { id: this.id } };
  }

  /** Sets the pin to `id` when no revision is set yet. The deployment layer calls it with the revision id of each listing it receives. */
  adopt(id: string): void {
    if (this.id === null) {
      this.set(id);
    }
  }

  /** Sets the pin to `id`. The next listing of the deployment lists that revision. */
  move(id: string): void {
    if (this.id !== id) {
      this.set(id);
    }
  }

  private set(id: string): void {
    this.id = id;
    this.onChange(id);
  }
}
