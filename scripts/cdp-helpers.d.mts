export declare function snowflakeCompare(a: string, b: string): -1 | 0 | 1
export declare function snowflakeGt(a: string, b: string): boolean
export declare function snowflakeLte(a: string, b: string): boolean
export declare function filterAdapterFailureLines(text: string): string[]
export declare function scanTraceFailures(
  tracePath: string | undefined,
  offset?: number,
): Promise<{ available: boolean; failures: string[]; delta: string }>
export declare function traceOffsetOf(tracePath: string | undefined): number
export declare function resolveBotToken(credsPath?: string): string
