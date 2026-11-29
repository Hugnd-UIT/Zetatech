import * as React from "react";

const breakpoint = 768;

export function useIsMobile() {
  const [mobile, setMobile] = React.useState<boolean | undefined>(undefined);

  React.useEffect(() => {
    const media = window.matchMedia(`(max-width: ${breakpoint - 1}px)`);

    const update = () => {
      setMobile(window.innerWidth < breakpoint);
    };

    media.addEventListener("change", update);
    setMobile(window.innerWidth < breakpoint);

    return () => media.removeEventListener("change", update);
  }, []);

  return !!mobile;
}
