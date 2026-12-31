interface Surface {
  elements: { Box(props: { children: never[] }): object };
  onPointer(listener: (event: { type: string; button?: string }) => void): void;
  post(data: string): void;
}

// A transparent pointer target, with none of the desktop button's hover paint.
export default function backdrop(_props: unknown, surface: Surface) {
  surface.onPointer(({ type, button }) => {
    if (type === 'up' && button === 'left') surface.post('dismiss');
  });
  return surface.elements.Box({ children: [] });
}
