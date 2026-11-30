import { rpc } from "../rpc";

const describeRequest = (input: RequestInfo | URL) => {
  const raw =
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.toString()
        : input.url;
  try {
    const url = new URL(raw);
    return `${url.origin}${url.pathname}`;
  } catch {
    return raw;
  }
};

export const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const request = describeRequest(input);
  try {
    const response = await rpc.httpFetch(input, init);
    if (!response.ok) {
      console.error(
        `HTTP request failed: ${request} returned ${response.status} ${response.statusText}`,
      );
    }
    return response;
  } catch (error) {
    console.error(`HTTP request failed: ${request}`, error);
    throw error;
  }
};
