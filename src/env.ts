export const DEFAULT_BASE_URL = "https://api.fastapicloud.com/api/v1"
export const DEFAULT_DASHBOARD_URL = "https://dashboard.fastapicloud.com"

/**
 * Test injection seam for `loadEnvironment`. In production all fields default
 * to real `os` / `fs` / `process.env` reads — overrides are for unit tests.
 *
 * In the browser (vscode.dev) the dynamic Node imports throw and the
 * try/catch returns defaults, so this function is effectively a no-op there.
 */
export interface EnvironmentDeps {
  homedir?: () => string
  platform?: () => NodeJS.Platform
  getAppData?: () => string | undefined
  getConfigHome?: () => string | undefined
  getConfigOverride?: () => string | undefined
  readFile?: (path: string) => Promise<string>
  pathJoin?: (...parts: string[]) => string
}

export function deriveDashboardUrl(baseUrl: string): string {
  try {
    const url = new URL(baseUrl)
    const dashboardHostname = url.hostname.replace(/^api\./, "dashboard.")
    return `https://${dashboardHostname}`
  } catch {
    return DEFAULT_DASHBOARD_URL
  }
}

export async function getCloudCliConfigDir(deps: EnvironmentDeps = {}) {
  const os = await import("node:os")
  const path = await import("node:path")
  const home = (deps.homedir ?? os.homedir)()
  const join = deps.pathJoin ?? path.join
  const override = (
    deps.getConfigOverride ?? (() => process.env.FASTAPI_CLOUD_CLI_CONFIG_DIR)
  )()
  if (override) {
    const expanded = /^~(?:[/\\]|$)/.test(override)
      ? join(home, override.slice(1))
      : override
    return path.resolve(expanded)
  }
  if (!home) {
    throw new Error("Unable to determine home directory for config file")
  }
  const plat = (deps.platform ?? os.platform)()
  if (plat === "darwin") {
    return join(home, "Library", "Application Support", "fastapi-cli")
  }
  if (plat === "win32") {
    const appData = (deps.getAppData ?? (() => process.env.APPDATA))()
    return join(appData ?? home, "fastapi-cli")
  }
  const configHome = (
    deps.getConfigHome ?? (() => process.env.XDG_CONFIG_HOME)
  )()
  return join(configHome ?? join(home, ".config"), "fastapi-cli")
}

export async function loadEnvironment(
  deps: EnvironmentDeps = {},
): Promise<{ baseUrl: string; dashboardUrl: string }> {
  try {
    // Dynamic imports so this module loads cleanly in the browser bundle
    // (vscode.dev). On failure the catch returns defaults.
    const fsp = await import("node:fs/promises")
    const path = await import("node:path")
    const pathJoin = deps.pathJoin ?? path.join
    const readFile = deps.readFile ?? ((p: string) => fsp.readFile(p, "utf-8"))
    const configPath = pathJoin(await getCloudCliConfigDir(deps), "cli.json")
    const raw = await readFile(configPath)
    const config = JSON.parse(raw)
    const baseUrl = config.base_api_url || DEFAULT_BASE_URL
    return {
      baseUrl,
      dashboardUrl: deriveDashboardUrl(baseUrl),
    }
  } catch {
    return {
      baseUrl: DEFAULT_BASE_URL,
      dashboardUrl: DEFAULT_DASHBOARD_URL,
    }
  }
}
