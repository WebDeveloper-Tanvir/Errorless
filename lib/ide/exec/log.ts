/** Structured one-line JSON logs. Never pass source code, stdin or program output here. */
export function logExec(event: string, fields: Record<string, string | number | boolean | null | undefined> = {}) {
  const line = JSON.stringify({ t: new Date().toISOString(), svc: "ide-exec", event, ...fields })
  if (event.endsWith("_error") || event === "failure") console.error(line)
  else console.log(line)
}
