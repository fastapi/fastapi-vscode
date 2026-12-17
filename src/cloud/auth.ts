import {
  type AuthenticationProvider,
  type AuthenticationProviderAuthenticationSessionsChangeEvent,
  type AuthenticationSession,
  authentication,
  CancellationError,
  Disposable,
  EventEmitter,
  env,
  FileSystemError,
  ProgressLocation,
  RelativePattern,
  Uri,
  window,
  workspace,
} from "vscode"
import { getCloudCliConfigDir } from "../env"
import { log } from "../utils/logger"
import { trackCloudSignIn } from "../utils/telemetry"
import type { ApiService } from "./api"
import { cloudCli } from "./cli"

export const AUTH_PROVIDER_ID = "fastapi-vscode"
export const NAME = "FastAPI Cloud"
const AUTH_FILE_NAME = "auth.json"
const SIGN_IN_FAILED_MESSAGE =
  "Unable to sign in to FastAPI Cloud. Please try again."
export const SESSION_ID = "fastapi-cloud-session"
export const ACCOUNT_ID = "fastapi-cloud-account"
export const REVOKE_FAILED_MESSAGE =
  "Couldn't sign out on FastAPI Cloud, so this login stays valid until it expires."

async function getCliAuthUri(): Promise<Uri> {
  return Uri.joinPath(Uri.file(await getCloudCliConfigDir()), AUTH_FILE_NAME)
}

export class CloudAuthenticationProvider
  implements AuthenticationProvider, Disposable
{
  private lastSession?: AuthenticationSession
  private cachedLabel: { token: string; label: string } | null = null
  // Treat all tokens as opaque; only FastAPI Cloud can reject them.
  private rejectedTokens = new Set<string>()

  private authWatcher?: Disposable

  private _onDidChangeSessions =
    new EventEmitter<AuthenticationProviderAuthenticationSessionsChangeEvent>()
  private _disposable: Disposable

  constructor(
    private readonly apiService: ApiService,
    private readonly getWorkspaceRoot: () => Uri | null,
  ) {
    this._disposable = Disposable.from(
      authentication.registerAuthenticationProvider(
        AUTH_PROVIDER_ID,
        NAME,
        this,
        {
          supportsMultipleAccounts: false,
        },
      ),
      apiService.onDidRejectToken((token) => this.rejectToken(token)),
      this._onDidChangeSessions,
    )
  }

  async startWatching() {
    const token = await this.getCurrentToken()
    if (token && !this.lastSession) this.lastSession = this.toSession(token)
    const refresh = () =>
      this.checkAndFireAuthState().catch(() =>
        log("Could not refresh the FastAPI Cloud session."),
      )

    const dir = await getCloudCliConfigDir().catch(() => undefined)
    if (!dir) return
    const watcher = workspace.createFileSystemWatcher(
      new RelativePattern(Uri.file(dir), AUTH_FILE_NAME),
    )
    this.authWatcher = Disposable.from(
      watcher,
      watcher.onDidCreate(refresh),
      watcher.onDidChange(refresh),
      watcher.onDidDelete(refresh),
    )

    // Catch a credential change between the initial read and listener registration.
    await refresh()
  }

  private async checkAndFireAuthState() {
    const token = await this.getCurrentToken()
    if (token === this.lastSession?.accessToken) return
    if (!token) {
      if (!(await this.getCurrentToken()) && this.lastSession) {
        this.fireSignOut(this.toSession(this.lastSession.accessToken))
      }
      return
    }

    const [session] = await this.getSessions()
    if (session && session.accessToken === (await this.getCurrentToken())) {
      this.fireSignIn(session)
    }
  }

  get onDidChangeSessions() {
    return this._onDidChangeSessions.event
  }

  private async getToken(): Promise<string | undefined> {
    const content = await workspace.fs.readFile(await getCliAuthUri())
    const config = JSON.parse(Buffer.from(content).toString("utf8")) as {
      access_token?: unknown
    } | null
    return typeof config?.access_token === "string"
      ? config.access_token
      : undefined
  }

  public async getSessions(): Promise<AuthenticationSession[]> {
    try {
      const token = await this.getCurrentToken()
      if (!token) return []

      if (this.cachedLabel?.token !== token) {
        const info = await this.apiService.getUser(token)
        if (this.rejectedTokens.has(token)) {
          return []
        }
        if (info?.email) {
          this.cachedLabel = { token, label: info.email }
        }
      }
      return [this.toSession(token)]
    } catch {
      return []
    }
  }

  private toSession(token: string): AuthenticationSession {
    const label =
      this.cachedLabel?.token === token ? this.cachedLabel.label : NAME
    return {
      id: SESSION_ID,
      accessToken: token,
      account: { id: ACCOUNT_ID, label },
      scopes: [],
    }
  }

  private async getCurrentToken(): Promise<string | undefined> {
    try {
      const token = await this.getToken()
      return token && !this.rejectedTokens.has(token) ? token : undefined
    } catch {
      return undefined
    }
  }

  private async rejectToken(token: string): Promise<void> {
    if (this.rejectedTokens.has(token)) return
    this.rejectedTokens.add(token)
    try {
      if ((await this.getToken()) !== token) return
    } catch {
      return
    }
    // VS Code's Accounts menu only drops accounts listed in `removed`.
    this.fireSignOut(this.toSession(token))
  }

  private fireSignIn(session: AuthenticationSession): void {
    const previous = this.lastSession
    if (previous?.accessToken === session.accessToken) return
    const sameAccount = previous?.account.label === session.account.label
    this.lastSession = session
    if (!previous) trackCloudSignIn()
    // Accounts groups entries by label, so replacing a label must remove the old entry.
    this._onDidChangeSessions.fire({
      added: sameAccount ? [] : [session],
      removed: previous && !sameAccount ? [previous] : [],
      changed: sameAccount ? [session] : [],
    })
  }

  private fireSignOut(session: AuthenticationSession): void {
    this.cachedLabel = null
    this.lastSession = undefined
    this._onDidChangeSessions.fire({
      added: [],
      removed: [session],
      changed: [],
    })
  }

  private async signInWithCli(): Promise<void> {
    const command = await cloudCli.resolveCloudCli(
      this.getWorkspaceRoot() ?? undefined,
    )
    if (!command) throw new CancellationError()

    const { data } = await cloudCli.runCloudCliJson<{
      device_code: string
      verification_uri_complete: string
      interval: number
    }>(command, ["auth", "login"])
    if (
      typeof data?.device_code !== "string" ||
      !data.device_code ||
      !Number.isInteger(data.interval) ||
      typeof data.verification_uri_complete !== "string" ||
      !/^https?:\/\//i.test(data.verification_uri_complete)
    )
      throw new Error("Could not start FastAPI Cloud sign-in.")

    if (!(await env.openExternal(Uri.parse(data.verification_uri_complete)))) {
      throw new Error("Could not open the FastAPI Cloud sign-in page.")
    }

    // The CLI waits up to five minutes and writes the login to auth.json.
    const result = await window.withProgress(
      {
        location: ProgressLocation.Notification,
        title: "Signing in to FastAPI Cloud...",
        cancellable: true,
      },
      async (_progress, cancellation) => {
        if (cancellation.isCancellationRequested) throw new CancellationError()
        const abort = new AbortController()
        const listener = cancellation.onCancellationRequested(() =>
          abort.abort(),
        )
        try {
          return await cloudCli.runCloudCliJson<{ authenticated: boolean }>(
            command,
            [
              "auth",
              "wait",
              "--device-code",
              data.device_code,
              "--interval",
              String(Math.max(5, data.interval)),
            ],
            { signal: abort.signal, timeout: 330_000 },
          )
        } finally {
          listener.dispose()
        }
      },
    )
    if (result.data?.authenticated !== true) {
      throw new Error(SIGN_IN_FAILED_MESSAGE)
    }
  }

  public async createSession(): Promise<AuthenticationSession> {
    const [existingSession] = await this.getSessions()
    if (existingSession) return existingSession

    try {
      await this.signInWithCli()

      const [session] = await this.getSessions()
      if (!session) {
        throw new Error(SIGN_IN_FAILED_MESSAGE)
      }

      window.showInformationMessage(
        `Signed in to FastAPI Cloud as ${session.account.label}`,
      )

      this.fireSignIn(session)
      return session
    } catch (error) {
      if (!(error instanceof CancellationError)) {
        void window.showErrorMessage(SIGN_IN_FAILED_MESSAGE)
      }
      throw error
    }
  }

  public async removeSession(sessionId: string): Promise<void> {
    if (sessionId !== SESSION_ID) return
    const token = await this.getToken().catch(() => undefined)
    if (!token) return
    const session = this.toSession(token)
    const previousToken = this.lastSession?.accessToken
    try {
      await workspace.fs.delete(await getCliAuthUri())
    } catch (error) {
      if (
        !(error instanceof FileSystemError && error.code === "FileNotFound")
      ) {
        throw error
      }
    }

    if (this.lastSession?.accessToken === previousToken) {
      this.fireSignOut(session)
    }

    try {
      await this.apiService.logout(token)
    } catch (error) {
      log(`Could not revoke the token: ${error}`)
      void window.showWarningMessage(REVOKE_FAILED_MESSAGE)
    }
  }

  async signOut(): Promise<void> {
    await this.removeSession(SESSION_ID)
  }

  public async dispose() {
    this.authWatcher?.dispose()
    this.authWatcher = undefined
    this._disposable.dispose()
  }
}
