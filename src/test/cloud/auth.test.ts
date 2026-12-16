import * as assert from "node:assert"
import sinon from "sinon"
import * as vscode from "vscode"
import { ApiService } from "../../cloud/api"
import {
  ACCOUNT_ID,
  CloudAuthenticationProvider,
  REVOKE_FAILED_MESSAGE,
  SESSION_ID,
} from "../../cloud/auth"
import { cloudCli } from "../../cloud/cli"
import { mockResponse, stubFs } from "../testUtils"

const SESSION_TOKEN = "fcs_test_token"

// FastAPI Cloud issued JWTs before session tokens.
function createJwtToken(payload: Record<string, unknown>): string {
  const header = { alg: "HS256", typ: "JWT" }
  const headerEncoded = Buffer.from(JSON.stringify(header)).toString(
    "base64url",
  )
  const payloadEncoded = Buffer.from(JSON.stringify(payload)).toString(
    "base64url",
  )
  const signature = Buffer.from("signature").toString("base64url")
  return `${headerEncoded}.${payloadEncoded}.${signature}`
}

function authFile(token: string): Buffer {
  return Buffer.from(JSON.stringify({ access_token: token }))
}

function createMockContext(): vscode.ExtensionContext {
  const secrets: Record<string, string> = {}
  return {
    secrets: {
      get: sinon.stub().callsFake(async (key: string) => secrets[key]),
      store: sinon.stub().callsFake(async (key: string, value: string) => {
        secrets[key] = value
      }),
      delete: sinon.stub().callsFake(async (key: string) => {
        delete secrets[key]
      }),
      onDidChange: new vscode.EventEmitter<vscode.SecretStorageChangeEvent>()
        .event,
    },
  } as unknown as vscode.ExtensionContext
}

suite("cloud/auth", () => {
  suite("CloudAuthenticationProvider", () => {
    let fsStub: ReturnType<typeof stubFs>

    setup(() => {
      sinon
        .stub(vscode.authentication, "registerAuthenticationProvider")
        .returns({ dispose: sinon.stub() } as any)
      fsStub = stubFs()
    })

    teardown(() => {
      fsStub.restore()
      sinon.restore()
    })

    function createProvider() {
      const context = createMockContext()
      const apiService = new ApiService()
      const root = vscode.Uri.file("/test-workspace")
      const command = {
        executable: "fastapi",
        args: ["cloud"],
        cwd: root.fsPath,
      }
      const cli = {
        hasCloudCliHost: sinon.stub(cloudCli, "hasCloudCliHost").returns(true),
        resolveCloudCli: sinon
          .stub(cloudCli, "resolveCloudCli")
          .resolves(command),
        runCloudCliJson: sinon.stub(cloudCli, "runCloudCliJson"),
      }
      const provider = new CloudAuthenticationProvider(
        context,
        apiService,
        () => root,
      )
      return { provider, context, apiService, cli, root, command }
    }

    suite("getSessions", () => {
      test("returns session when valid token exists on filesystem", async () => {
        fsStub.fake.readFile.resolves(authFile(SESSION_TOKEN))

        const fetchStub = sinon
          .stub(globalThis, "fetch")
          .resolves(
            mockResponse({ email: "test@example.com", full_name: "Test" }),
          )

        const { provider } = createProvider()
        const sessions = await provider.getSessions()

        assert.strictEqual(sessions.length, 1)
        assert.strictEqual(sessions[0].accessToken, SESSION_TOKEN)
        assert.strictEqual(sessions[0].account.label, "test@example.com")
        assert.ok(fetchStub.calledOnce)

        await provider.dispose()
      })

      test("returns session for a legacy JWT, without reading its expiry", async () => {
        // Only FastAPI Cloud decides that a token expired.
        const token = createJwtToken({
          exp: Math.floor(Date.now() / 1000) - 3600,
        })
        fsStub.fake.readFile.resolves(authFile(token))
        sinon
          .stub(globalThis, "fetch")
          .resolves(
            mockResponse({ email: "test@example.com", full_name: "Test" }),
          )

        const { provider } = createProvider()
        const sessions = await provider.getSessions()

        assert.strictEqual(sessions.length, 1)
        assert.strictEqual(sessions[0].accessToken, token)

        await provider.dispose()
      })

      test("rejects the token without deleting shared credentials", async () => {
        fsStub.fake.readFile.resolves(authFile(SESSION_TOKEN))
        sinon
          .stub(globalThis, "fetch")
          .resolves(mockResponse({ detail: "Invalid credentials" }, false, 401))

        const { provider } = createProvider()
        const changed =
          new Promise<vscode.AuthenticationProviderAuthenticationSessionsChangeEvent>(
            (resolve) => provider.onDidChangeSessions(resolve),
          )

        const sessions = await provider.getSessions()
        const event = await changed

        assert.strictEqual(sessions.length, 0)
        assert.strictEqual(event.removed?.length, 1)
        assert.strictEqual(event.removed[0].id, SESSION_ID)
        assert.strictEqual(event.removed[0].account.id, ACCOUNT_ID)
        assert.ok(fsStub.fake.delete.notCalled)
        assert.deepStrictEqual(await provider.getSessions(), [])

        await provider.dispose()
      })

      test("keeps a token that replaced the rejected one", async () => {
        // A new sign-in wrote SESSION_TOKEN while a request with the old
        // token was in flight.
        fsStub.fake.readFile.resolves(authFile(SESSION_TOKEN))
        const fetchStub = sinon
          .stub(globalThis, "fetch")
          .resolves(
            mockResponse({ email: "test@example.com", full_name: "Test" }),
          )
        fetchStub.onFirstCall().resolves(mockResponse({}, false, 401))

        const { provider, apiService } = createProvider()
        const fired = sinon.stub()
        provider.onDidChangeSessions(fired)

        await apiService.getUser("fcs_old")
        await new Promise((resolve) => setTimeout(resolve, 0))

        assert.ok(fsStub.fake.delete.notCalled)
        assert.ok(fired.notCalled)
        const sessions = await provider.getSessions()
        assert.strictEqual(sessions[0].accessToken, SESSION_TOKEN)

        await provider.dispose()
      })

      test("a late rejection of an old token doesn't revive the current token", async () => {
        fsStub.fake.readFile.resolves(authFile(SESSION_TOKEN))
        sinon.stub(globalThis, "fetch").resolves(mockResponse({}, false, 401))
        const { provider, apiService } = createProvider()

        await provider.getSessions()
        await apiService.getUser("fcs_old")

        assert.deepStrictEqual(await provider.getSessions(), [])
        assert.ok(fsStub.fake.delete.notCalled)

        await provider.dispose()
      })

      test("returns no sessions when the credentials are missing or invalid", async () => {
        const { provider } = createProvider()
        const fetch = sinon.stub(globalThis, "fetch")
        fsStub.fake.readFile.rejects(vscode.FileSystemError.FileNotFound())
        assert.deepStrictEqual(await provider.getSessions(), [])

        fsStub.fake.readFile.resolves(Buffer.from('{"access_token":123}'))
        assert.deepStrictEqual(await provider.getSessions(), [])
        sinon.assert.notCalled(fetch)
        await provider.dispose()
      })

      test("uses cached label on subsequent calls", async () => {
        fsStub.fake.readFile.resolves(authFile(SESSION_TOKEN))

        const fetchStub = sinon
          .stub(globalThis, "fetch")
          .resolves(
            mockResponse({ email: "cached@example.com", full_name: "Cached" }),
          )

        const { provider } = createProvider()

        // First call fetches and caches the label
        const sessions1 = await provider.getSessions()
        assert.strictEqual(sessions1[0].account.label, "cached@example.com")
        assert.strictEqual(fetchStub.callCount, 1)

        // Second call uses cached label, no new fetch
        const sessions2 = await provider.getSessions()
        assert.strictEqual(sessions2[0].account.label, "cached@example.com")
        assert.strictEqual(fetchStub.callCount, 1)

        await provider.dispose()
      })

      test("doesn't reuse the cached label for a different token", async () => {
        fsStub.fake.readFile.resolves(authFile("fcs_old"))
        const fetchStub = sinon
          .stub(globalThis, "fetch")
          .resolves(mockResponse({ email: "old@example.com" }))
        const { provider } = createProvider()
        await provider.getSessions()

        fsStub.fake.readFile.resolves(authFile(SESSION_TOKEN))
        fetchStub.resolves(mockResponse({ email: "new@example.com" }))
        const [session] = await provider.getSessions()
        assert.strictEqual(session.account.label, "new@example.com")

        fsStub.fake.readFile.resolves(authFile("fcs_other"))
        fetchStub.resolves(mockResponse({}, false, 500))
        const [fallbackSession] = await provider.getSessions()
        assert.strictEqual(fallbackSession.account.label, "FastAPI Cloud")

        await provider.dispose()
      })

      test("falls back to default label when getUser fails", async () => {
        fsStub.fake.readFile.resolves(authFile(SESSION_TOKEN))

        sinon.stub(globalThis, "fetch").rejects(new Error("network error"))

        const { provider } = createProvider()
        const sessions = await provider.getSessions()

        assert.strictEqual(sessions.length, 1)
        assert.strictEqual(sessions[0].account.label, "FastAPI Cloud")

        await provider.dispose()
      })
    })

    suite("removeSession", () => {
      test("clears shared credentials and revokes the token without invoking the CLI", async () => {
        fsStub.fake.readFile.resolves(authFile(SESSION_TOKEN))
        fsStub.fake.delete.callsFake(async () => {
          fsStub.fake.readFile.rejects(vscode.FileSystemError.FileNotFound())
        })
        const { provider, cli, apiService } = createProvider()
        const logout = sinon.stub(apiService, "logout").resolves()
        const changed = sinon.spy()
        provider.onDidChangeSessions(changed)

        await provider.signOut()

        const [readUri] = fsStub.fake.readFile.firstCall.args
        sinon.assert.calledOnceWithExactly(fsStub.fake.delete, readUri)
        sinon.assert.calledOnceWithExactly(logout, SESSION_TOKEN)
        sinon.assert.callOrder(fsStub.fake.delete, logout)
        sinon.assert.notCalled(cli.resolveCloudCli)
        sinon.assert.notCalled(cli.runCloudCliJson)
        assert.strictEqual(changed.firstCall.args[0].removed[0].id, SESSION_ID)
        assert.deepStrictEqual(await provider.getSessions(), [])
        await provider.dispose()
      })

      test("clears a browser session even if token revocation fails", async () => {
        const { provider, context, apiService, cli } = createProvider()
        cli.hasCloudCliHost.returns(false)
        await context.secrets.store("fastapi-cloud-access-token", SESSION_TOKEN)
        const logout = sinon
          .stub(apiService, "logout")
          .rejects(new Error("offline"))
        const warning = sinon.stub(vscode.window, "showWarningMessage")

        await provider.signOut()

        assert.strictEqual(
          await context.secrets.get("fastapi-cloud-access-token"),
          undefined,
        )
        sinon.assert.calledOnceWithExactly(logout, SESSION_TOKEN)
        assert.deepStrictEqual(warning.args, [[REVOKE_FAILED_MESSAGE]])
        sinon.assert.notCalled(cli.runCloudCliJson)
        await provider.dispose()
      })

      test("skips token revocation when already signed out", async () => {
        fsStub.fake.readFile.rejects(vscode.FileSystemError.FileNotFound())
        const { provider, cli, apiService } = createProvider()
        const logout = sinon.stub(apiService, "logout")

        await provider.signOut()

        sinon.assert.notCalled(fsStub.fake.delete)
        sinon.assert.notCalled(logout)
        sinon.assert.notCalled(cli.resolveCloudCli)
        await provider.dispose()
      })
    })

    suite("createSession", () => {
      const authorization = {
        device_code: "device-code",
        verification_uri_complete:
          "https://auth.example.com/device?user_code=USER-CODE",
        interval: 5,
      }

      function stubProgress(
        token: vscode.CancellationToken = {
          isCancellationRequested: false,
          onCancellationRequested: sinon.stub().returns({ dispose() {} }),
        },
      ) {
        return sinon
          .stub(vscode.window, "withProgress")
          .callsFake(async (_options, task) =>
            task({ report: sinon.stub() }, token),
          )
      }

      test("returns an existing CLI session without launching the CLI", async () => {
        fsStub.fake.readFile.resolves(authFile(SESSION_TOKEN))
        sinon
          .stub(globalThis, "fetch")
          .resolves(mockResponse({ email: "test@example.com" }))
        const { provider, cli } = createProvider()

        const session = await provider.createSession()

        assert.strictEqual(session.accessToken, SESSION_TOKEN)
        assert.strictEqual(session.account.label, "test@example.com")
        sinon.assert.notCalled(cli.resolveCloudCli)
        await provider.dispose()
      })

      test("opens the CLI authorization URL and uses the session saved by the CLI", async () => {
        fsStub.fake.readFile.resolves(authFile("fcs_old"))
        const fetchStub = sinon.stub(globalThis, "fetch")
        fetchStub.onFirstCall().resolves(mockResponse({}, false, 401))
        fetchStub.resolves(mockResponse({ email: "new@example.com" }))
        const { provider, cli, root, command } = createProvider()
        cli.runCloudCliJson.onFirstCall().resolves({ data: authorization })
        cli.runCloudCliJson.onSecondCall().callsFake(async () => {
          fsStub.fake.readFile.resolves(authFile(SESSION_TOKEN))
          return { data: { authenticated: true } }
        })
        const open = sinon.stub(vscode.env, "openExternal").resolves(true)
        const info = sinon.stub(vscode.window, "showInformationMessage")
        const progress = stubProgress()
        const changed = sinon.spy()
        provider.onDidChangeSessions(changed)

        const session = await provider.createSession()

        sinon.assert.calledOnceWithExactly(cli.resolveCloudCli, root)
        sinon.assert.calledWithExactly(cli.runCloudCliJson.firstCall, command, [
          "auth",
          "login",
        ])
        sinon.assert.calledWithExactly(
          cli.runCloudCliJson.secondCall,
          command,
          ["auth", "wait", "--device-code", "device-code", "--interval", "5"],
          sinon.match({ signal: sinon.match.instanceOf(AbortSignal) }),
        )
        assert.strictEqual(
          open.firstCall.args[0].toString(true),
          authorization.verification_uri_complete,
        )
        assert.strictEqual(progress.firstCall.args[0].cancellable, true)
        assert.strictEqual(session.accessToken, SESSION_TOKEN)
        assert.deepStrictEqual(info.args, [
          ["Signed in to FastAPI Cloud as new@example.com"],
        ])
        assert.ok(changed.args.some(([event]) => event.added[0] === session))
        sinon.assert.notCalled(fsStub.fake.writeFile)
        await provider.dispose()
      })

      test("stops when CLI discovery has already shown setup instructions", async () => {
        fsStub.fake.readFile.rejects(vscode.FileSystemError.FileNotFound())
        const { provider, cli } = createProvider()
        cli.resolveCloudCli.resolves(undefined)

        await assert.rejects(
          () => provider.createSession(),
          vscode.CancellationError,
        )

        sinon.assert.notCalled(cli.runCloudCliJson)
        await provider.dispose()
      })

      test("stops before polling when the approval page cannot open", async () => {
        fsStub.fake.readFile.rejects(vscode.FileSystemError.FileNotFound())
        const { provider, cli } = createProvider()
        cli.runCloudCliJson.resolves({ data: authorization })
        sinon.stub(vscode.env, "openExternal").resolves(false)

        await assert.rejects(
          () => provider.createSession(),
          /Could not open the FastAPI Cloud sign-in page/,
        )
        sinon.assert.calledOnce(cli.runCloudCliJson)
        await provider.dispose()
      })

      test("cancels the CLI wait when the sign-in progress is cancelled", async () => {
        fsStub.fake.readFile.rejects(vscode.FileSystemError.FileNotFound())
        const { provider, cli } = createProvider()
        const cancellation = new vscode.CancellationTokenSource()
        stubProgress(cancellation.token)
        sinon.stub(vscode.env, "openExternal").resolves(true)
        cli.runCloudCliJson.onFirstCall().resolves({ data: authorization })
        cli.runCloudCliJson
          .onSecondCall()
          .callsFake(async (_command, _args, options) => {
            cancellation.cancel()
            assert.ok(options?.signal?.aborted)
            throw new vscode.CancellationError()
          })

        await assert.rejects(
          () => provider.createSession(),
          vscode.CancellationError,
        )

        cancellation.dispose()
        await provider.dispose()
      })

      test("signs in with SecretStorage in a browser-only host", async () => {
        const { provider, context, apiService, cli } = createProvider()
        cli.hasCloudCliHost.returns(false)
        sinon.stub(apiService, "requestDeviceCode").resolves({
          device_code: authorization.device_code,
          user_code: "USER-CODE",
          verification_uri: "https://auth.example.com/device",
        })
        sinon.stub(apiService, "pollDeviceToken").resolves(SESSION_TOKEN)
        sinon
          .stub(apiService, "getUser")
          .resolves({ email: "web@example.com", full_name: "Web" })
        const open = sinon.stub(vscode.env, "openExternal").resolves(true)
        sinon.stub(vscode.window, "showInformationMessage")
        stubProgress()

        const session = await provider.createSession()

        assert.strictEqual(session.accessToken, SESSION_TOKEN)
        assert.strictEqual(
          await context.secrets.get("fastapi-cloud-access-token"),
          SESSION_TOKEN,
        )
        assert.strictEqual(
          open.firstCall.args[0].toString(true),
          "https://auth.example.com/device?user_code=USER-CODE",
        )
        sinon.assert.notCalled(cli.resolveCloudCli)
        await provider.dispose()
      })
    })

    suite("watching credentials", () => {
      function stubAuthWatcher() {
        const watcher = {
          ignoreCreateEvents: false,
          ignoreChangeEvents: false,
          ignoreDeleteEvents: false,
          onDidCreate: sinon.stub().returns({ dispose: sinon.stub() }),
          onDidChange: sinon.stub().returns({ dispose: sinon.stub() }),
          onDidDelete: sinon.stub().returns({ dispose: sinon.stub() }),
          dispose: sinon.stub(),
        }
        const create = sinon
          .stub(vscode.workspace, "createFileSystemWatcher")
          .returns(watcher)
        return { watcher, create }
      }

      test("removes the Accounts session when the CLI clears its auth file", async () => {
        fsStub.fake.readFile.resolves(authFile(SESSION_TOKEN))
        const { provider, apiService } = createProvider()
        const { watcher } = stubAuthWatcher()
        sinon.stub(apiService, "getUser").resolves({
          email: "test@example.com",
          full_name: "Test",
        })
        try {
          await provider.startWatching()
          const [session] = await provider.getSessions()
          assert.ok(session)
          const changed = sinon.spy()
          provider.onDidChangeSessions(changed)

          fsStub.fake.readFile.rejects(vscode.FileSystemError.FileNotFound())
          await watcher.onDidDelete.firstCall.args[0]()

          assert.deepStrictEqual(changed.args, [
            [{ added: [], removed: [session], changed: [] }],
          ])
          assert.deepStrictEqual(await provider.getSessions(), [])
        } finally {
          await provider.dispose()
        }
      })

      test("keeps the Accounts session if CLI credentials reappear before sign-out", async () => {
        const readFile = fsStub.fake.readFile.resolves(authFile(SESSION_TOKEN))
        const { provider } = createProvider()
        const { watcher } = stubAuthWatcher()
        try {
          await provider.startWatching()
          const changed = sinon.spy()
          provider.onDidChangeSessions(changed)

          readFile
            .onCall(readFile.callCount)
            .rejects(vscode.FileSystemError.FileNotFound())
          await watcher.onDidDelete.firstCall.args[0]()

          sinon.assert.notCalled(changed)
        } finally {
          await provider.dispose()
        }
      })

      test("adds the Accounts session once when the CLI saves a login", async () => {
        fsStub.fake.readFile.rejects(vscode.FileSystemError.FileNotFound())
        const { provider, apiService } = createProvider()
        const { watcher, create } = stubAuthWatcher()
        sinon.stub(apiService, "getUser").resolves({
          email: "test@example.com",
          full_name: "Test",
        })
        try {
          await provider.startWatching()
          const [pattern] = create.firstCall.args
          assert.ok(pattern instanceof vscode.RelativePattern)
          assert.strictEqual(pattern.pattern, "auth.json")
          const changed = sinon.spy()
          provider.onDidChangeSessions(changed)

          fsStub.fake.readFile.resolves(authFile(SESSION_TOKEN))
          await Promise.all([
            watcher.onDidCreate.firstCall.args[0](),
            watcher.onDidChange.firstCall.args[0](),
          ])

          const [session] = await provider.getSessions()
          assert.strictEqual(session.account.label, "test@example.com")
          assert.deepStrictEqual(changed.args, [
            [{ added: [session], removed: [], changed: [] }],
          ])
        } finally {
          await provider.dispose()
        }
        sinon.assert.calledOnce(watcher.dispose)
      })

      test("replaces the Accounts entry when the CLI switches accounts", async () => {
        fsStub.fake.readFile.rejects(vscode.FileSystemError.FileNotFound())
        const { provider, apiService } = createProvider()
        const { watcher } = stubAuthWatcher()
        const getUser = sinon.stub(apiService, "getUser")
        getUser.resolves({ email: "first@example.com", full_name: "First" })
        try {
          await provider.startWatching()
          fsStub.fake.readFile.resolves(authFile(SESSION_TOKEN))
          await watcher.onDidCreate.firstCall.args[0]()
          const [previous] = await provider.getSessions()
          const changed = sinon.spy()
          provider.onDidChangeSessions(changed)

          fsStub.fake.readFile.resolves(authFile("fcs_other"))
          getUser.resolves({ email: "second@example.com", full_name: "Second" })
          await watcher.onDidChange.firstCall.args[0]()
          const [session] = await provider.getSessions()

          assert.strictEqual(session.account.label, "second@example.com")
          assert.deepStrictEqual(changed.args, [
            [{ added: [session], removed: [previous], changed: [] }],
          ])
        } finally {
          await provider.dispose()
        }
      })

      test("watches the browser sign-in secret", async () => {
        const { provider, context, apiService, cli } = createProvider()
        cli.hasCloudCliHost.returns(false)
        const { create } = stubAuthWatcher()
        const subscribe = sinon
          .stub(context.secrets, "onDidChange")
          .returns({ dispose: sinon.stub() })
        sinon.stub(apiService, "getUser").resolves({
          email: "web@example.com",
          full_name: "Web",
        })
        try {
          await provider.startWatching()
          const changed =
            new Promise<vscode.AuthenticationProviderAuthenticationSessionsChangeEvent>(
              (resolve) => provider.onDidChangeSessions(resolve),
            )
          await context.secrets.store(
            "fastapi-cloud-access-token",
            SESSION_TOKEN,
          )
          subscribe.firstCall.args[0]({ key: "fastapi-cloud-access-token" })

          const event = await changed
          assert.strictEqual(event.added?.[0]?.account.label, "web@example.com")
          sinon.assert.notCalled(create)
        } finally {
          await provider.dispose()
        }
      })
    })
  })
})
