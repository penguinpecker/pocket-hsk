export async function request(route, b, token) {
  const r = await fetch(
    "/api/" + route,
    b
      ? {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-pocket-session": token,
          },
          body: JSON.stringify(b),
        }
      : {},
  );
  const d = await r.json();
  if (!r.ok) throw Error(d.error || "Request failed.");
  return d;
}
export const receiptURL = tx => "/api/receipt?tx=" + tx;
