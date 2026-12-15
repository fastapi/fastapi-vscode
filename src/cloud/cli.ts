import * as vscode from "vscode"
import { minimumCloudCliVersion as minimum } from "../../package.json"
import { ui } from "./ui/dialogs"

interface CloudCliCommand {
  executable: string
  args: string[]
  cwd?: string
}

async function readCliVersionOutput({
  executable,
  args,
  cwd,
}: CloudCliCommand): Promise<string> {
  // The browser extension host can't load Node modules.
  const { execFile } = await import("node:child_process")
  const { promisify, stripVTControlCharacters } = await import("node:util")

  const { stdout } = await promisify(execFile)(
    executable,
    [...args, "--version"],
    {
      cwd,
      timeout: 10_000,
      windowsHide: true,
    },
  )
  return stripVTControlCharacters(stdout).trim()
}

async function getSelectedPythonInterpreterPath(
  root: vscode.Uri,
): Promise<string | undefined> {
  try {
    const extension = vscode.extensions.getExtension("ms-python.python")
    if (!extension) return undefined
    const { environments } = extension.isActive
      ? extension.exports
      : await extension.activate()
    const selected = await environments.getActiveEnvironmentPath(root)
    return (await environments.resolveEnvironment(selected))?.executable?.uri
      ?.fsPath
  } catch {
    return undefined
  }
}

async function checkCloudCliWorkspace(
  root: vscode.Uri | undefined,
): Promise<boolean> {
  if (
    (root && root.scheme !== "file") ||
    typeof process === "undefined" ||
    !process.versions?.node
  ) {
    await ui.showInformationMessage(
      "To use FastAPI Cloud commands, open a local folder in VS Code Desktop or connect to a remote workspace such as Codespaces.",
    )
    return false
  }
  if (!vscode.workspace.isTrusted) {
    const action = await ui.showInformationMessage(
      "Trust this workspace to use FastAPI Cloud commands.",
      "Manage Workspace Trust",
    )
    if (action === "Manage Workspace Trust") {
      await vscode.commands.executeCommand("workbench.trust.manage")
    }
    return false
  }
  if (!root && vscode.workspace.workspaceFolders?.length) {
    await ui.showInformationMessage("Choose a workspace folder to continue.")
    return false
  }
  return true
}

async function checkCloudCliInstallation(
  root: vscode.Uri | undefined,
  readVersionOutput: typeof readCliVersionOutput,
): Promise<CloudCliCommand | string> {
  const interpreter = root && (await getSelectedPythonInterpreterPath(root))
  if (root && !interpreter) {
    return "Select a Python interpreter for this folder. If needed, install the Microsoft Python extension, then run Python: Select Interpreter."
  }

  const cwd = root?.fsPath
  const command = interpreter
    ? {
        executable: interpreter,
        args: ["-I", "-m", "fastapi_cloud_cli", "cloud"],
        cwd,
      }
    : { executable: "fastapi", args: ["cloud"], cwd }
  const output = await readVersionOutput(command).catch(() => "")
  const version = /^FastAPI Cloud CLI version: (\d+\.\d+\.\d+)$/.exec(
    output,
  )?.[1]
  let reason = "Install or update the FastAPI Cloud tools to continue."
  if (version) {
    if (version.localeCompare(minimum, "en", { numeric: true }) >= 0) {
      return command
    }
    reason = `Update the FastAPI Cloud tools to version ${minimum} or newer. Found ${version}.`
  }

  const host = vscode.env.remoteName
    ? "remote workspace host"
    : "machine running VS Code"
  const requirement = `"fastapi-cloud-cli>=${minimum}"`
  if (interpreter) {
    return `${reason} On the ${host}, use uv add --dev ${requirement} for a uv project and select its environment in VS Code. Otherwise, select a virtual environment and run uv pip install --upgrade ${requirement} with it activated.`
  }
  return `${reason} On the ${host}, run uv tool install --upgrade "fastapi[standard]" --with ${requirement}. Make sure fastapi is on PATH.`
}

/** Pass the target folder, or undefined for sign-in from an empty window. */
export async function resolveCloudCli(
  root: vscode.Uri | undefined,
  readVersionOutput = readCliVersionOutput,
): Promise<CloudCliCommand | undefined> {
  if (!(await checkCloudCliWorkspace(root))) return undefined

  const result = await checkCloudCliInstallation(root, readVersionOutput)
  if (typeof result !== "string") return result

  void ui.showInformationMessage(`${result} Then run the command again.`)
  return undefined
}
