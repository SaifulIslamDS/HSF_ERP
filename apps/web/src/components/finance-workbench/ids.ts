"use client";

import { useEffect, useState } from "react";

/**
 * A stable idempotency key for one client form instance. It is generated after
 * mount so server and client markup stay identical; the server generates a
 * random key when the field is still empty.
 */
export function useIdempotencyKey(): string {
  const [key, setKey] = useState("");
  useEffect(() => {
    setKey(crypto.randomUUID());
  }, []);
  return key;
}
