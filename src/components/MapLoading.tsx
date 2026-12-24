import { ZentrumLoading } from "./zentrum/ZentrumLoading";

/** An empty plan while its code loads, as the plan itself looks before its first reading. */
export function MapLoading() {
  return (
    <div className="zentrum-schematic">
      <div className="zentrum-schematic-stage">
        <ZentrumLoading />
      </div>
    </div>
  );
}
