import * as vscode from "vscode"
import { minimumCloudCliVersion as minimum } from "../../package.json"
import { getCloudCliConfigDir } from "../env"
import { ui } from "./ui/dialogs"

export interface CloudCliCommand {
  executable: string
  args: string[]
  cwd?: string
}

interface CloudCliOptions {
  timeout?: number
  signal?: AbortSignal
}

function hasCloudCliHost() {
  return typeof process !== "undefined" && !!process.versions?.node
}

async function runCloudCli(
  { executable, args, cwd }: CloudCliCommand,
  commandArgs: string[],
  { timeout = 10_000, signal }: CloudCliOptions = {},
) {
  // The browser extension host can't load Node modules.
  const { execFile } = await import("node:child_process")
  const { promisify, stripVTControlCharacters } = await import("node:util")
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    FASTAPI_CLOUD_CLI_CONFIG_DIR: await getCloudCliConfigDir(),
  }
  if (commandArgs[0] === "deploy") {
    // Deploy prefers an inherited CI token over the VS Code user's session.
    delete env.FASTAPI_CLOUD_TOKEN
  }

  const { stdout } = await promisify(execFile)(
    executable,
    [...args, ...commandArgs],
    {
      cwd,
      env,
      signal,
      timeout,
      windowsHide: true,
    },
  )
  return stripVTControlCharacters(stdout).trim()
}

function readCliVersionOutput(command: CloudCliCommand) {
  return runCloudCli(command, ["--version"])
}

async function runCloudCliJson<T>(
  command: CloudCliCommand,
  args: string[],
  options?: CloudCliOptions,
): Promise<{ data?: T }> {
  try {
    return JSON.parse(await runCloudCli(command, [...args, "--json"], options))
  } catch (error) {
    if (options?.signal?.aborted) throw new vscode.CancellationError()
    // Subprocess errors can contain credentials. Only use known error codes.
    let cliError: { code?: string; hint?: string; message?: string } | undefined
    const stdout = (error as { stdout?: string } | undefined)?.stdout
    if (typeof stdout === "string") {
      try {
        cliError = JSON.parse(stdout).error
      } catch {}
    }
    switch (cliError?.code) {
      case "cancelled":
        throw new vscode.CancellationError()
      case "network_error":
        throw new Error(
          "Unable to connect to FastAPI Cloud. Please check your network connection and try again.",
        )
      case "permission_denied":
        if (
          typeof cliError.message === "string" &&
          /^App limit reached \(\d+\)\. Upgrade your plan to create more apps\.$/.test(
            cliError.message,
          )
        ) {
          throw new Error(cliError.message)
        }
        throw new Error("FastAPI Cloud denied this request.")
      case "not_linked":
        throw new Error("No FastAPI Cloud app is linked to this folder.")
      case "not_logged_in":
        throw new Error("Please sign in to FastAPI Cloud first.")
      case "invalid_input":
        // CLI 0.29.2 identifies an oversized archive with this hint.
        if (
          cliError.hint ===
          "You can exclude files from the deployment with a .fastapicloudignore file."
        ) {
          throw new Error(
            "The archive is too large. Exclude files with .fastapicloudignore.",
          )
        }
        break
      case "timeout":
        throw new Error(
          "The FastAPI Cloud request timed out. Please try again.",
        )
    }
    throw new Error("The FastAPI Cloud CLI command failed. Please try again.")
  }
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
  if ((root && root.scheme !== "file") || !hasCloudCliHost()) {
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
  if (version && version.localeCompare(minimum, "en", { numeric: true }) >= 0) {
    return command
  }

  const action = version ? "Update" : "Install or update"
  const location = interpreter ? " in the selected Python environment" : ""
  return `${action} the FastAPI Cloud CLI to ${minimum} or newer${location}.`
}

/** Pass the target folder, or undefined for sign-in from an empty window. */
export async function resolveCloudCli(
  root: vscode.Uri | undefined,
  readVersionOutput = readCliVersionOutput,
): Promise<CloudCliCommand | undefined> {
  if (!(await checkCloudCliWorkspace(root))) return undefined

  const result = await checkCloudCliInstallation(root, readVersionOutput)
  if (typeof result !== "string") return result

  void ui.showInformationMessage(result)
  return undefined
}

export const cloudCli = { hasCloudCliHost, resolveCloudCli, runCloudCliJson }
