/** Tiny DOM helper: builds elements with textContent only (no innerHTML, so model data can never inject markup). */
export function el(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text !== undefined) n.textContent = text;
  return n;
}
