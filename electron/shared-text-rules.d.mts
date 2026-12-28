type TextOperation = { action: string; folder_id?: string; path?: string; start_line?: number; end_line?: number; pattern?: string; max_matches?: number };
export declare function textRequest(operation: TextOperation): boolean;
export declare function visibleTextPath(relative: unknown): relative is string;
export declare function validTextRequest(operation: TextOperation): boolean;
