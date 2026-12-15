import * as assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import sinon from "sinon"
import * as vscode from "vscode"
import { minimumCloudCliVersion } from "../../../package.json"
import { resolveCloudCli } from "../../cloud/cli"
import { ui } from "../../cloud/ui/dialogs"

const root = vscode.Uri.file(tmpdir())
const python = vscode.Uri.joinPath(root, "environment", "bin", "python")
const version = `FastAPI Cloud CLI version: ${minimumCloudCliVersion}`

suite("cloud/CLI dependency", () => {
  let getExtension: sinon.SinonStub
  let notification: sinon.SinonStub
  let checkVersion: sinon.SinonStub

  setup(() => {
    sinon.stub(vscode.workspace, "isTrusted").value(true)
    sinon.stub(vscode.workspace, "workspaceFolders").value(undefined)
    getExtension = sinon
      .stub(vscode.extensions, "getExtension")
      .withArgs("ms-python.python")
    notification = sinon.stub(ui, "showInformationMessage").resolves(undefined)
    checkVersion = sinon.stub().resolves(version)
  })
  teardown(() => sinon.restore())

  function selectPython(uri = python, isActive = true) {
    const getActiveEnvironmentPath = sinon.stub().returns(uri.fsPath)
    const environments = {
      getActiveEnvironmentPath,
      resolveEnvironment: async () => ({ executable: { uri } }),
    }
    const activate = sinon.stub().resolves({ environments })
    getExtension.returns({
      isActive,
      activate,
      exports: isActive ? { environments } : undefined,
    })
    return { getActiveEnvironmentPath, activate }
  }

  test("activates Python and uses the selected interpreter for the requested folder", async () => {
    const { getActiveEnvironmentPath, activate } = selectPython(python, false)
    assert.deepEqual(await resolveCloudCli(root, checkVersion), {
      executable: python.fsPath,
      args: ["-I", "-m", "fastapi_cloud_cli", "cloud"],
      cwd: root.fsPath,
    })
    sinon.assert.calledOnce(activate)
    sinon.assert.calledOnceWithExactly(getActiveEnvironmentPath, root)
    sinon.assert.notCalled(notification)
  })

  test("asks for an interpreter when the Python extension is unavailable", async () => {
    assert.equal(await resolveCloudCli(root, checkVersion), undefined)
    sinon.assert.notCalled(checkVersion)
    sinon.assert.calledOnceWithExactly(
      notification,
      sinon.match(/Python: Select Interpreter/),
    )
  })

  test("shows uv tool setup when the CLI check fails in an empty window", async () => {
    checkVersion.rejects(new Error("private stderr"))
    assert.equal(await resolveCloudCli(undefined, checkVersion), undefined)
    sinon.assert.calledOnceWithExactly(checkVersion, {
      cwd: undefined,
      executable: "fastapi",
      args: ["cloud"],
    })
    sinon.assert.notCalled(getExtension)
    sinon.assert.calledOnceWithExactly(
      notification,
      sinon.match(
        /Install or update.*uv tool install.*fastapi\[standard\].*on PATH.*run the command again/,
      ),
    )
    assert.doesNotMatch(notification.firstCall.args[0], /private stderr/)
  })

  test("prompts for an update on the remote host when the CLI is below the minimum", async () => {
    selectPython()
    sinon.stub(vscode.env, "remoteName").value("codespaces")
    checkVersion.resolves("FastAPI Cloud CLI version: 0.29.1")
    assert.equal(await resolveCloudCli(root, checkVersion), undefined)
    sinon.assert.calledOnce(checkVersion)
    const message = notification.firstCall.args[0]
    assert.match(message, /Update the FastAPI Cloud tools.*Found 0\.29\.1/)
    assert.ok(message.includes(minimumCloudCliVersion))
    assert.match(
      message,
      /remote workspace host.*uv add --dev.*uv pip install --upgrade/,
    )
  })

  test("does not probe in virtual or untrusted workspaces", async () => {
    assert.equal(
      await resolveCloudCli(
        vscode.Uri.parse("github://repo/project"),
        checkVersion,
      ),
      undefined,
    )
    sinon.stub(vscode.workspace, "isTrusted").value(false)
    assert.equal(await resolveCloudCli(root, checkVersion), undefined)
    sinon.assert.notCalled(checkVersion)
    sinon.assert.notCalled(getExtension)
    sinon.assert.calledWith(
      notification,
      sinon.match(/Trust this workspace/),
      "Manage Workspace Trust",
    )
  })

  const testDir = process.env.FASTAPI_CLOUD_TEST_DIR
  if (testDir) {
    suite("installed CLI", () => {
      test("reads the version through the selected interpreter", async () => {
        const uri = vscode.Uri.file(join(testDir, "bin", "python"))
        selectPython(uri)
        assert.equal((await resolveCloudCli(root))?.executable, uri.fsPath)
      })

      test("reads the version on PATH when the host forces color", async () => {
        sinon.stub(process, "env").value({
          ...process.env,
          PATH: join(testDir, "bin"),
          TERM: "xterm-256color",
          FORCE_COLOR: "1",
        })
        assert.equal((await resolveCloudCli(undefined))?.executable, "fastapi")
      })
    })
  }
})
