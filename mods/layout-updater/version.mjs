export function supportedNode(value) {
  const match = /^v?(\d+)\.(\d+)/.exec(String(value).trim());
  return Boolean(match && (+match[1] > 22 || (+match[1] === 22 && +match[2] >= 15)));
}
