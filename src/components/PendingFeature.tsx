interface PendingFeatureProps {
  name: string;
  phase: number;
}

/** Explicit placeholder for a module that is not implemented yet. Never pretends to work. */
export function PendingFeature({ name, phase }: PendingFeatureProps) {
  return (
    <div className="pending-feature">
      {name} is not implemented yet (planned for Phase {phase}).
    </div>
  );
}
