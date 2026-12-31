// Keep native input values, steps and keyboard controls in the provider's units.
// Only the displayed position and pointer travel use two equal half-tracks.
export function tuningPosition(slider) {
  const center = Number(slider.dataset.center);
  const delta = slider.valueAsNumber - center;
  const span = delta < 0 ? center - slider.min : slider.max - center;
  return span ? 0.5 + delta / (2 * span) : 0.5;
}

export function tuningValue(slider, position) {
  const center = Number(slider.dataset.center);
  const span = position < 0.5 ? center - slider.min : slider.max - center;
  return center + (2 * position - 1) * span;
}
