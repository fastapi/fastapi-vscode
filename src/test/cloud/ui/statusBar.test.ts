import * as assert from "node:assert"
import sinon from "sinon"
import * as vscode from "vscode"
import { StatusBarManager } from "../../../cloud/ui/statusBar"
import { createMemento } from "../../testUtils"

function mockStatusBarItem(): vscode.StatusBarItem {
  const item = vscode.window.createStatusBarItem()
  sinon.stub(item, "show").returns()
  sinon.stub(item, "dispose").returns()
  return item
}

suite("cloud/ui/statusBar", () => {
  let workspaceState: vscode.Memento
  setup(() => {
    workspaceState = createMemento()
  })
  teardown(() => sinon.restore())

  suite("statuses", () => {
    test("shows sign in when no session", async () => {
      const statusBarItem = mockStatusBarItem()
      const manager = new StatusBarManager(
        statusBarItem,
        async () => null,
        () => null,
        workspaceState,
      )

      sinon.stub(vscode.authentication, "getSession").resolves(undefined)

      await manager.update()

      assert.strictEqual(statusBarItem.text, "$(cloud) Sign into FastAPI Cloud")
    })

    test("shows deploy when no workspace folder", async () => {
      const statusBarItem = mockStatusBarItem()
      const manager = new StatusBarManager(
        statusBarItem,
        async () => null,
        () => null,
        workspaceState,
      )

      sinon.stub(vscode.authentication, "getSession").resolves({} as any)

      await manager.update()

      assert.strictEqual(
        statusBarItem.text,
        "$(rocket) Deploy to FastAPI Cloud",
      )
    })

    test("shows deploy when workspace not configured", async () => {
      const statusBarItem = mockStatusBarItem()
      const manager = new StatusBarManager(
        statusBarItem,
        async () => null,
        () => vscode.Uri.parse("file:///workspace"),
        workspaceState,
      )

      sinon.stub(vscode.authentication, "getSession").resolves({} as any)

      await manager.update()

      assert.strictEqual(
        statusBarItem.text,
        "$(rocket) Deploy to FastAPI Cloud",
      )
    })

    test("shows app slug when linked", async () => {
      const statusBarItem = mockStatusBarItem()
      const manager = new StatusBarManager(
        statusBarItem,
        async () => ({ app_id: "a1", team_id: "t1", app_slug: "my-app" }),
        () => vscode.Uri.parse("file:///workspace"),
        workspaceState,
      )

      sinon.stub(vscode.authentication, "getSession").resolves({} as any)

      await manager.update()

      assert.strictEqual(statusBarItem.text, "$(cloud) my-app")
    })

    test("restores the fetched slug after reload for the matching linked app", async () => {
      const statusBarItem = mockStatusBarItem()
      const getConfig = sinon.stub().resolves({ app_id: "a1", team_id: "t1" })
      const getWorkspace = () => vscode.Uri.parse("file:///workspace")
      const manager = new StatusBarManager(
        statusBarItem,
        getConfig,
        getWorkspace,
        workspaceState,
      )

      sinon.stub(vscode.authentication, "getSession").resolves({} as any)

      await manager.update()

      assert.strictEqual(statusBarItem.text, "$(cloud) FastAPI Cloud")

      await manager.setAppSlug("a1", "my-app")
      assert.strictEqual(statusBarItem.text, "$(cloud) my-app")
      manager.dispose()

      const reloadedItem = mockStatusBarItem()
      const reloaded = new StatusBarManager(
        reloadedItem,
        getConfig,
        getWorkspace,
        workspaceState,
      )
      await reloaded.update()
      assert.strictEqual(reloadedItem.text, "$(cloud) my-app")

      getConfig.resolves({ app_id: "a2", team_id: "t1" })
      await reloaded.update()
      assert.strictEqual(reloadedItem.text, "$(cloud) FastAPI Cloud")
    })

    test("keeps the sign-in label if an older config read finishes after sign-out", async () => {
      const statusBarItem = mockStatusBarItem()
      const config = { app_id: "a1", team_id: "t1", app_slug: "my-app" }
      let finishRead!: (value: typeof config) => void
      const pendingConfig = new Promise<typeof config>((resolve) => {
        finishRead = resolve
      })
      const getConfig = sinon.stub().returns(pendingConfig)
      const workspaceRoot = vscode.Uri.parse("file:///workspace")
      const manager = new StatusBarManager(
        statusBarItem,
        getConfig,
        () => workspaceRoot,
        workspaceState,
      )
      const getSession = sinon.stub(vscode.authentication, "getSession")
      getSession.onFirstCall().resolves({} as vscode.AuthenticationSession)
      getSession.onSecondCall().resolves(undefined)

      const signedInUpdate = manager.update()
      await manager.update()
      sinon.assert.calledOnce(getConfig)
      finishRead(config)
      await signedInUpdate

      assert.strictEqual(statusBarItem.text, "$(cloud) Sign into FastAPI Cloud")
    })

    test("shows sign in on error", async () => {
      const statusBarItem = mockStatusBarItem()
      const manager = new StatusBarManager(
        statusBarItem,
        async () => null,
        () => null,
        workspaceState,
      )

      sinon
        .stub(vscode.authentication, "getSession")
        .rejects(new Error("Auth failed"))

      await manager.update()

      assert.strictEqual(statusBarItem.text, "$(cloud) Sign into FastAPI Cloud")
    })
  })

  suite("show", () => {
    test("sets up status bar and registers editor listener", () => {
      const statusBarItem = mockStatusBarItem()
      const manager = new StatusBarManager(
        statusBarItem,
        async () => null,
        () => null,
        workspaceState,
      )

      const listenerStub = sinon.stub(
        vscode.window,
        "onDidChangeActiveTextEditor",
      )
      const disposable = { dispose: sinon.stub() }
      listenerStub.returns(disposable as any)

      manager.show()

      assert.strictEqual(statusBarItem.text, "$(cloud) FastAPI Cloud")
      assert.ok((statusBarItem.show as sinon.SinonStub).calledOnce)
      assert.ok(listenerStub.calledOnce)
    })

    test("does not register duplicate editor listener", () => {
      const statusBarItem = mockStatusBarItem()
      const manager = new StatusBarManager(
        statusBarItem,
        async () => null,
        () => null,
        workspaceState,
      )

      const listenerStub = sinon.stub(
        vscode.window,
        "onDidChangeActiveTextEditor",
      )
      const disposable = { dispose: sinon.stub() }
      listenerStub.returns(disposable as any)

      manager.show()
      manager.show()

      // Should only register once
      assert.ok(listenerStub.calledOnce)
    })

    test("debounces updates on active editor change", () => {
      const statusBarItem = mockStatusBarItem()
      const manager = new StatusBarManager(
        statusBarItem,
        async () => null,
        () => null,
        workspaceState,
      )

      const clock = sinon.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout"],
      })
      const updateStub = sinon.stub(manager, "update").resolves()

      let editorChangeCallback:
        | ((e: vscode.TextEditor | undefined) => void)
        | undefined
      sinon
        .stub(vscode.window, "onDidChangeActiveTextEditor")
        .callsFake((cb) => {
          editorChangeCallback = cb
          return { dispose: sinon.stub() } as any
        })

      manager.show()

      editorChangeCallback!(undefined)
      clock.tick(60)
      editorChangeCallback!(undefined)

      // The first change's deadline passes, but the second change reset it.
      clock.tick(60)
      assert.strictEqual(updateStub.callCount, 0)
      editorChangeCallback!(undefined)

      // Wait until 100ms after the most recent change, not the first one.
      clock.tick(99)
      assert.strictEqual(updateStub.callCount, 0)
      clock.tick(1)
      assert.strictEqual(updateStub.callCount, 1)

      // No additional updates should follow once editor changes stop.
      clock.tick(1000)
      assert.strictEqual(updateStub.callCount, 1)
      manager.dispose()
    })
  })

  suite("dispose", () => {
    test("disposes listener and status bar item", () => {
      const statusBarItem = mockStatusBarItem()
      const manager = new StatusBarManager(
        statusBarItem,
        async () => null,
        () => null,
        workspaceState,
      )

      const disposeStub = sinon.stub()
      sinon.stub(vscode.window, "onDidChangeActiveTextEditor").returns({
        dispose: disposeStub,
      } as any)

      manager.show()
      manager.dispose()

      assert.ok(disposeStub.calledOnce)
      assert.ok((statusBarItem.dispose as sinon.SinonStub).calledOnce)
    })

    test("does not update after disposal with an editor change pending", () => {
      const statusBarItem = mockStatusBarItem()
      const manager = new StatusBarManager(
        statusBarItem,
        async () => null,
        () => null,
        workspaceState,
      )

      const clock = sinon.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout"],
      })
      const updateStub = sinon.stub(manager, "update").resolves()

      let editorChangeCallback:
        | ((e: vscode.TextEditor | undefined) => void)
        | undefined
      sinon
        .stub(vscode.window, "onDidChangeActiveTextEditor")
        .callsFake((cb) => {
          editorChangeCallback = cb
          return { dispose: sinon.stub() } as any
        })

      manager.show()

      editorChangeCallback!(undefined)
      clock.tick(50)
      assert.strictEqual(updateStub.callCount, 0)

      // Disposal must prevent the pending update, even after its deadline.
      manager.dispose()
      clock.tick(1000)
      assert.strictEqual(updateStub.callCount, 0)
    })
  })
})
