import { PASS, type RouteHandler } from "./table.ts";

export function createComputerUsageRoutes(): RouteHandler {
  return async ({ res, path, method, json }) => {
    if (method !== "GET" || path !== "/api/computers/usage") return PASS;
    res.setHeader("cache-control", "private, no-store");
    return json(res, 410, { error: "Boat is unavailable in OpenBot" });
  };
}
