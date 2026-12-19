/** Fetch is the fetch function network calls go through, replaceable in tests. */
export type Fetch = (input: string, init: RequestInit) => Promise<Response>;
