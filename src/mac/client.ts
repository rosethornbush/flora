export async function readMac(path: string, signal?: AbortSignal) {
  if (!process.env.FLORA_MAC_URL || !process.env.FLORA_MAC_TOKEN)
    throw new Error("Mac companion not configured.");
  const url = new URL(path, process.env.FLORA_MAC_URL);
  if (url.protocol !== "https:" || url.username || url.password)
    throw new Error("Mac companion requires private HTTPS.");
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${process.env.FLORA_MAC_TOKEN}` },
    signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(20000)]),
    redirect: "error",
  });
  if (!response.ok) throw new Error(`Mac companion unavailable (${response.status}).`);
  return response.json();
}
