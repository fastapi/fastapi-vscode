import * as assert from "node:assert"
import sinon from "sinon"
import * as vscode from "vscode"
import type { App, Team } from "../../../cloud/types"
import { ui } from "../../../cloud/ui/dialogs"
import {
  createNewApp,
  pickExistingApp,
  pickTeam,
  pickWorkspaceFolder,
} from "../../../cloud/ui/pickers"
import { stubCloudCli } from "../../testUtils"

const command = { executable: "fastapi", args: ["cloud"] }

const team1: Team = { id: "t1", name: "Team One", slug: "team-one" }
const team2: Team = { id: "t2", name: "Team Two", slug: "team-two" }
const app1: App = {
  id: "a1",
  slug: "app-one",
  url: "https://app-one.fastapicloud.dev",
  team_id: "t1",
}
const app2: App = {
  id: "a2",
  slug: "app-two",
  url: "https://app-two.fastapicloud.dev",
  team_id: "t1",
}

suite("cloud/ui/pickers", () => {
  teardown(() => sinon.restore())

  suite("pickWorkspaceFolder", () => {
    test("returns null when no workspace folders", async () => {
      Object.defineProperty(vscode.workspace, "workspaceFolders", {
        value: undefined,
        configurable: true,
      })

      const errorStub = sinon.stub(vscode.window, "showErrorMessage")

      const result = await pickWorkspaceFolder("Select folder")

      assert.strictEqual(result, null)
      assert.ok(errorStub.calledOnceWith("No workspace folder open"))
    })

    test("auto-selects when only one folder", async () => {
      const folder = {
        uri: vscode.Uri.file("/tmp/project"),
        name: "project",
        index: 0,
      }
      Object.defineProperty(vscode.workspace, "workspaceFolders", {
        value: [folder],
        configurable: true,
      })

      const result = await pickWorkspaceFolder("Select folder")

      assert.strictEqual(result?.toString(), folder.uri.toString())
    })

    test("shows picker when multiple folders", async () => {
      const folder1 = {
        uri: vscode.Uri.file("/tmp/project1"),
        name: "project1",
        index: 0,
      }
      const folder2 = {
        uri: vscode.Uri.file("/tmp/project2"),
        name: "project2",
        index: 1,
      }
      Object.defineProperty(vscode.workspace, "workspaceFolders", {
        value: [folder1, folder2],
        configurable: true,
      })

      sinon
        .stub(vscode.window, "showQuickPick")
        .resolves({ label: "project2", uri: folder2.uri } as any)

      const result = await pickWorkspaceFolder("Select folder")

      assert.strictEqual(result?.toString(), folder2.uri.toString())
    })

    test("returns null when user cancels picker", async () => {
      const folder1 = {
        uri: vscode.Uri.file("/tmp/project1"),
        name: "project1",
        index: 0,
      }
      const folder2 = {
        uri: vscode.Uri.file("/tmp/project2"),
        name: "project2",
        index: 1,
      }
      Object.defineProperty(vscode.workspace, "workspaceFolders", {
        value: [folder1, folder2],
        configurable: true,
      })

      sinon.stub(vscode.window, "showQuickPick").resolves(undefined)

      const result = await pickWorkspaceFolder("Select folder")

      assert.strictEqual(result, null)
    })

    test("applies filter to folders", async () => {
      const folder1 = {
        uri: vscode.Uri.file("/tmp/project1"),
        name: "project1",
        index: 0,
      }
      const folder2 = {
        uri: vscode.Uri.file("/tmp/project2"),
        name: "project2",
        index: 1,
      }
      const folder3 = {
        uri: vscode.Uri.file("/tmp/project3"),
        name: "project3",
        index: 2,
      }
      Object.defineProperty(vscode.workspace, "workspaceFolders", {
        value: [folder1, folder2, folder3],
        configurable: true,
      })

      // Only folder2 passes the filter → auto-selected
      const result = await pickWorkspaceFolder(
        "Select folder",
        (uri) => uri.fsPath === folder2.uri.fsPath,
      )

      assert.strictEqual(result?.toString(), folder2.uri.toString())
    })

    test("returns null when filter matches no folders", async () => {
      const folder1 = {
        uri: vscode.Uri.file("/tmp/project1"),
        name: "project1",
        index: 0,
      }
      Object.defineProperty(vscode.workspace, "workspaceFolders", {
        value: [folder1],
        configurable: true,
      })

      const result = await pickWorkspaceFolder("Select folder", () => false)

      assert.strictEqual(result, null)
    })
  })

  suite("pickTeam", () => {
    test("auto-selects when only one team", async () => {
      const { run } = stubCloudCli()
      run.resolves({ data: { teams: [team1] } })

      const result = await pickTeam(command)

      assert.deepStrictEqual(result, team1)
      sinon.assert.calledOnceWithExactly(run, command, ["teams", "list"])
    })

    test("shows quick pick when multiple teams", async () => {
      stubCloudCli().run.resolves({ data: { teams: [team1, team2] } })

      sinon
        .stub(ui, "showQuickPick")
        .resolves({ label: team1.name, team: team1 } as any)

      const result = await pickTeam(command)

      assert.deepStrictEqual(result, team1)
    })

    test("returns null when no teams", async () => {
      stubCloudCli().run.resolves({ data: { teams: [] } })
      const errorStub = sinon.stub(ui, "showErrorMessage")

      const result = await pickTeam(command)

      assert.strictEqual(result, null)
      assert.ok(errorStub.calledOnce)
    })

    test("returns null on fetch error", async () => {
      stubCloudCli().run.rejects(new Error("Network error"))
      const errorStub = sinon.stub(ui, "showErrorMessage")

      const result = await pickTeam(command)

      assert.strictEqual(result, null)
      assert.ok(errorStub.calledOnce)
    })

    test("returns null when user cancels", async () => {
      stubCloudCli().run.resolves({ data: { teams: [team1, team2] } })

      sinon.stub(ui, "showQuickPick").resolves(undefined)

      const result = await pickTeam(command)

      assert.strictEqual(result, null)
    })
  })

  suite("pickExistingApp", () => {
    test("shows apps and returns selection", async () => {
      const { run } = stubCloudCli()
      run.resolves({ data: { apps: [app1, app2] } })

      sinon
        .stub(vscode.window, "showQuickPick")
        .resolves({ label: app1.slug, description: app1.url, app: app1 } as any)

      const result = await pickExistingApp(command, team1)

      assert.deepStrictEqual(result, app1)
      sinon.assert.calledOnceWithExactly(run, command, [
        "apps",
        "list",
        "--team-id",
        team1.id,
      ])
    })

    test("returns null when no apps", async () => {
      stubCloudCli().run.resolves({ data: { apps: [] } })
      const errorStub = sinon.stub(ui, "showErrorMessage")

      const result = await pickExistingApp(command, team1)

      assert.strictEqual(result, null)
      assert.ok(errorStub.calledOnce)
    })

    test("returns null on fetch error", async () => {
      stubCloudCli().run.rejects(new Error("Network error"))
      const errorStub = sinon.stub(ui, "showErrorMessage")

      const result = await pickExistingApp(command, team1)

      assert.strictEqual(result, null)
      assert.ok(errorStub.calledOnce)
    })

    test("returns null when user cancels", async () => {
      stubCloudCli().run.resolves({ data: { apps: [app1] } })

      sinon.stub(ui, "showQuickPick").resolves(undefined)

      const result = await pickExistingApp(command, team1)

      assert.strictEqual(result, null)
    })
  })

  suite("createNewApp", () => {
    test("creates app with valid name", async () => {
      const createdApp = { id: "a3", slug: "my-app" }
      const { run } = stubCloudCli()
      run.resolves({ data: { app: createdApp } })

      sinon.stub(vscode.window, "showInputBox").resolves("my-app")

      const result = await createNewApp(command, team1, "default-name")

      assert.deepStrictEqual(result, createdApp)
      sinon.assert.calledOnceWithExactly(
        run,
        command,
        ["apps", "create", "--team-id", team1.id, "--name", "my-app"],
        { timeout: 0 },
      )
    })

    test("returns null when user cancels input", async () => {
      const { run } = stubCloudCli()

      sinon.stub(vscode.window, "showInputBox").resolves(undefined)

      const result = await createNewApp(command, team1, "default-name")

      assert.strictEqual(result, null)
      sinon.assert.notCalled(run)
    })

    test("passes validateInput that enforces naming rules", async () => {
      const inputStub = sinon
        .stub(vscode.window, "showInputBox")
        .resolves(undefined)

      await createNewApp(command, team1, "default-name")

      const options = inputStub.firstCall.args[0] as vscode.InputBoxOptions
      const validate = options.validateInput!

      // Valid names
      assert.strictEqual(validate("ab"), null)
      assert.strictEqual(validate("my-app-123"), null)

      // Too short
      assert.ok(validate("a"))
      assert.ok(validate(""))

      // Invalid characters
      assert.ok(validate("My App"))
      assert.ok(validate("my_app"))
      assert.ok(validate("MY-APP"))
    })

    test("returns null on a CLI error", async () => {
      const { run } = stubCloudCli()
      run.rejects(new Error("FastAPI Cloud denied this request."))

      sinon.stub(vscode.window, "showInputBox").resolves("my-app")
      const errorStub = sinon.stub(ui, "showErrorMessage")

      const result = await createNewApp(command, team1, "default-name")

      assert.strictEqual(result, null)
      assert.ok(errorStub.calledOnce)
    })
  })
})
