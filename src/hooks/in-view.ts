import { useEffect, useState, type RefObject } from "react";

/**
 * Whether an element shows at least `insetPx` above the viewport's bottom edge; `undefined` until
 * measured. `elementKey` names the element, which remounts under another key.
 */
export function useIsInView(
  ref: RefObject<HTMLElement | null>,
  { elementKey, insetPx }: { elementKey: string; insetPx: number },
): boolean | undefined {
  const [isInView, setIsInView] = useState<boolean>();

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new IntersectionObserver(
      (entries) => setIsInView(entries.at(-1)?.isIntersecting),
      { rootMargin: `0px 0px -${insetPx}px 0px` },
    );
    observer.observe(element);
    return () => {
      observer.disconnect();
      setIsInView(undefined);
    };
  }, [ref, elementKey, insetPx]);

  return isInView;
}
