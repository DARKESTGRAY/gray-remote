use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread;
use std::time::Duration;
use tungstenite::{connect, Message};
use url::Url;

#[derive(Debug, Deserialize)]
struct CommandRequest {
    #[serde(rename = "type")]
    _kind: Option<String>,
    id: Option<String>,
    action: Option<String>,
    command: Option<String>,
    shell: Option<String>,
    path: Option<String>,
    content: Option<String>,
    query: Option<String>,
    destructive: Option<bool>,
    confirmed: Option<bool>,
}

#[derive(Debug, Serialize)]
struct CommandResult {
    #[serde(rename = "type")]
    kind: &'static str,
    id: Option<String>,
    action: String,
    ok: bool,
    result: Value,
    ts: String,
}

fn ts() -> String { Utc::now().to_rfc3339() }

fn is_destructive_command(cmd: &str) -> bool {
    let raw = cmd.to_lowercase();
    let s = format!(" {} ", raw.replace('\t', " "));
    // file redirection/overwrite is state-changing
    if raw.contains(">>") || raw.contains(" >") { return true; }
    let pats = [
        " remove-item", "remove-item ", " del ", " erase ", " rm ", " rmdir ", " rd ", " del /", " del \\",
        "format-volume", "clear-disk", "initialize-disk",
        "reg add", "reg delete", "reg import", "regedit",
        "stop-service", "restart-service", "start-service", "set-service",
        "sc stop", "sc delete", "sc config",
        "taskkill", "stop-process", "shutdown", "restart-computer", "stop-computer",
        "diskpart", "bcdedit",
        "new-localuser", "remove-localuser", "set-localuser", "disable-localuser", "enable-localuser",
        "net user ", "net localgroup ", "net share ",
        "icacls ", "takeown ", "cacls ",
        "set-content", " out-file", "add-content", "clear-content", "set-itemproperty", "new-itemproperty", "remove-itemproperty",
        "move-item", "copy-item", "rename-item", "rename-computer",
        "new-item", "mkdir", " md ", " ni ",
        "remove-partition", "remove-physicaldisk",
        "schtasks /delete", "schtasks /change", "schtasks /create",
    ];
    if pats.iter().any(|p| s.contains(p)) { return true; }
    // drive format like: format c:
    if s.contains(" format ") && raw.contains(':') { return true; }
    false
}

fn backup_file(path: &Path) -> Result<Option<String>, String> {
    if !path.exists() { return Ok(None); }
    let meta = fs::metadata(path).map_err(|e| e.to_string())?;
    if !meta.is_file() { return Err("target exists but is not a file".into()); }
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    let bak_dir = parent.join(".rsb-backups");
    fs::create_dir_all(&bak_dir).map_err(|e| e.to_string())?;
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("file");
    let stamp = Utc::now().format("%Y%m%dT%H%M%SZ");
    let bak = bak_dir.join(format!("{}.{}.bak", name, stamp));
    fs::copy(path, &bak).map_err(|e| e.to_string())?;
    Ok(Some(bak.to_string_lossy().to_string()))
}

fn truncate(s: String, max: usize) -> (String, bool) {
    if s.len() <= max { return (s, false); }
    let mut cut = max; while cut > 0 && !s.is_char_boundary(cut) { cut -= 1; }
    (format!("{}...[truncated]", &s[..cut]), true)
}

fn run_shell(command: &str, shell: &str) -> Value {
    let (prog, args): (&str, Vec<&str>) = match shell {
        "cmd" => ("cmd.exe", vec!["/C", command]),
        _ => ("powershell.exe", vec!["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", command]),
    };
    let output = Command::new(prog).args(&args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).output();
    match output {
        Ok(o) => {
            let (stdout, trunc_out) = truncate(String::from_utf8_lossy(&o.stdout).to_string(), 200_000);
            let (stderr, trunc_err) = truncate(String::from_utf8_lossy(&o.stderr).to_string(), 200_000);
            json!({"exitCode": o.status.code().unwrap_or(-1), "stdout": stdout, "stderr": stderr, "truncated": trunc_out || trunc_err})
        }
        Err(e) => json!({"exitCode": -1, "stdout": "", "stderr": e.to_string(), "truncated": false}),
    }
}

fn list_files(path: &str) -> Result<Value, String> {
    let p = PathBuf::from(if path.is_empty() { "." } else { path });
    let rd = fs::read_dir(&p).map_err(|e| format!("{}: {}", p.display(), e))?;
    let mut items: Vec<Value> = Vec::new();
    for e in rd {
        let e = e.map_err(|e| e.to_string())?;
        let md = e.metadata().ok();
        let is_dir = md.as_ref().map(|m| m.is_dir()).unwrap_or(false);
        let len = md.as_ref().map(|m| m.len()).unwrap_or(0);
        let modified = md.and_then(|m| m.modified().ok()).map(|t| { let dt: chrono::DateTime<Utc> = t.into(); dt.to_rfc3339() });
        items.push(json!({"name": e.file_name().to_string_lossy(), "path": e.path().to_string_lossy(), "isDir": is_dir, "size": len, "modified": modified}));
    }
    items.sort_by(|a,b| { let ad=a["isDir"].as_bool().unwrap_or(false); let bd=b["isDir"].as_bool().unwrap_or(false); bd.cmp(&ad).then(a["name"].as_str().cmp(&b["name"].as_str())) });
    Ok(json!({"path": p.to_string_lossy(), "items": items}))
}

fn read_file(path: &str) -> Result<Value, String> {
    let p = Path::new(path);
    let meta = fs::metadata(p).map_err(|e| format!("{}: {}", path, e))?;
    if !meta.is_file() { return Err("not a file".into()); }
    if meta.len() > 1024 * 1024 { return Err("file too large (>1MB); use run_command for targeted reads".into()); }
    let mut f = fs::File::open(p).map_err(|e| e.to_string())?;
    let mut buf = Vec::new(); f.read_to_end(&mut buf).map_err(|e| e.to_string())?;
    match String::from_utf8(buf) {
        Ok(s) => Ok(json!({"path": path, "encoding": "utf-8", "content": s, "size": meta.len()})),
        Err(e) => { let bytes = e.into_bytes(); let lossy = String::from_utf8_lossy(&bytes[..bytes.len().min(64*1024)]).to_string();
            Ok(json!({"path": path, "encoding": "utf-8-lossy", "content": lossy, "size": bytes.len(), "note": "binary/non-utf8 content was lossily decoded and truncated"})) }
    }
}

fn write_file_action(path: &str, content: &str) -> Result<Value, String> {
    let p = Path::new(path);
    if let Some(parent) = p.parent() { if !parent.as_os_str().is_empty() { fs::create_dir_all(parent).map_err(|e| e.to_string())?; } }
    let backup = backup_file(p)?;
    let mut f = fs::File::create(p).map_err(|e| e.to_string())?;
    f.write_all(content.as_bytes()).map_err(|e| e.to_string())?;
    Ok(json!({"path": path, "bytesWritten": content.as_bytes().len(), "backup": backup}))
}

fn check_processes(query: &str) -> Result<Value, String> {
    let q = query.replace("'", "''");
    let cmd = if q.is_empty() {
        "Get-Process | Select-Object -First 50 Id,ProcessName,CPU,WorkingSet64,Path | ConvertTo-Json -Compress".to_string()
    } else {
        format!("Get-Process | Where-Object {{ $_.ProcessName -like '*{}*' -or $_.Path -like '*{}*' }} | Select-Object Id,ProcessName,CPU,WorkingSet64,Path | ConvertTo-Json -Compress", q, q)
    };
    Ok(run_shell(&cmd, "powershell"))
}

fn system_info() -> Value {
    let cmd = r#"$os=Get-CimInstance Win32_OperatingSystem; $cs=Get-CimInstance Win32_ComputerSystem; [pscustomobject]@{Hostname=$env:COMPUTERNAME; User=$env:USERNAME; OS=$os.Caption; Version=$os.Version; Arch=$env:PROCESSOR_ARCHITECTURE; Domain=$cs.Domain; UptimeHours=[math]::Round(((Get-Date)-$os.LastBootUpTime).TotalHours,2)} | ConvertTo-Json -Compress"#;
    run_shell(cmd, "powershell")
}

fn handle(req: CommandRequest) -> CommandResult {
    let id = req.id.clone();
    let action = req.action.clone().unwrap_or_else(|| "unknown".into());
    let destructive = req.destructive.unwrap_or(false);
    let confirmed = req.confirmed.unwrap_or(false);
    let result = (|| -> Result<Value, String> {
        match action.as_str() {
            "run_command" => {
                let command = req.command.clone().ok_or("command required")?;
                let shell = req.shell.clone().unwrap_or_else(|| "powershell".into());
                let is_dest = destructive || is_destructive_command(&command);
                if is_dest && !confirmed { return Err("CONFIRMATION_REQUIRED: destructive command blocked. Re-send with confirmed=true after human review.".into()); }
                let mut r = run_shell(&command, &shell); r["destructive"] = json!(is_dest); Ok(r)
            }
            "list_files" => list_files(req.path.as_deref().unwrap_or(".")),
            "read_file" => read_file(req.path.clone().ok_or("path required")?.as_str()),
            "write_file" => {
                if !confirmed { return Err("CONFIRMATION_REQUIRED: write_file requires confirmed=true (a backup will be created before overwrite).".into()); }
                write_file_action(req.path.clone().ok_or("path required")?.as_str(), req.content.clone().ok_or("content required")?.as_str())
            }
            "check_processes" => check_processes(req.query.as_deref().unwrap_or("")),
            "system_info" => Ok(system_info()),
            _ => Err(format!("unknown action: {}", action)),
        }
    })();
    match result {
        Ok(v) => CommandResult { kind: "command_result", id, action, ok: true, result: v, ts: ts() },
        Err(e) => CommandResult { kind: "command_result", id, action, ok: false, result: json!({"error": e}), ts: ts() },
    }
}

fn slug(s: &str) -> String {
    let mut out: String = s.chars().map(|c| if c.is_ascii_alphanumeric() { c.to_ascii_lowercase() } else { '-' }).collect();
    while out.contains("--") { out = out.replace("--", "-"); }
    let t = out.trim_matches('-').to_string();
    t.chars().take(32).collect()
}

fn main() {
    let mut server = std::env::var("RSB_SERVER").unwrap_or_else(|_| "ws://127.0.0.1:8787/ws".into());
    let mut session = std::env::var("RSB_SESSION").unwrap_or_default();
    let mut name = std::env::var("RSB_NAME").unwrap_or_else(|_| std::env::var("COMPUTERNAME").unwrap_or_else(|_| "agent".into()));
    let mut args = std::env::args().skip(1);
    while let Some(a) = args.next() {
        match a.as_str() {
            "--server" => server = args.next().unwrap_or(server),
            "--session" => session = args.next().unwrap_or(session),
            "--name" => name = args.next().unwrap_or(name),
            _ => {}
        }
    }
    if session.is_empty() {
        let host = std::env::var("COMPUTERNAME").unwrap_or_else(|_| "agent".into());
        let user = std::env::var("USERNAME").unwrap_or_else(|_| "user".into());
        session = format!("{}-{}", slug(&host), slug(&user));
        if session == "-" || session.is_empty() { session = "agent".into(); }
    }
    loop {
        let mut u = Url::parse(&server).expect("invalid --server url");
        u.query_pairs_mut().append_pair("role", "agent");
        if !session.is_empty() { u.query_pairs_mut().append_pair("session", &session); }
        eprintln!("[rsb-agent] connecting to {} (session={})", server, if session.is_empty() { "<new>" } else { &session });
        match connect(u.as_str()) {
            Ok((mut socket, _)) => {
                eprintln!("[rsb-agent] connected");
                let hello = json!({"type":"hello","ts":ts(),"meta":{"name":name,"hostname":std::env::var("COMPUTERNAME").unwrap_or_default(),"user":std::env::var("USERNAME").unwrap_or_default(),"version":env!("CARGO_PKG_VERSION"),"os":"windows"}});
                let _ = socket.send(Message::Text(hello.to_string()));
                loop {
                    match socket.read() {
                        Ok(Message::Text(txt)) => {
                            let v: Value = match serde_json::from_str(&txt) { Ok(v) => v, Err(_) => continue };
                            let mtype = v.get("type").and_then(|x| x.as_str()).unwrap_or("");
                            if mtype == "registered" {
                                if let Some(sid) = v.get("sessionId").and_then(|x| x.as_str()) { session = sid.to_string(); eprintln!("[rsb-agent] SESSION_CODE={}", session); println!("SESSION_CODE={}", session); }
                                continue;
                            }
                            if mtype == "ping" { let pong = json!({"type":"pong","ts":ts(),"id":v.get("id")}); let _ = socket.send(Message::Text(pong.to_string())); continue; }
                            if mtype == "command_request" {
                                let req: Result<CommandRequest, _> = serde_json::from_value(v.clone());
                                match req {
                                    Ok(r) => { let res = handle(r); let payload = serde_json::to_string(&res).unwrap(); if socket.send(Message::Text(payload)).is_err() { break; } }
                                    Err(e) => { let err = json!({"type":"error","error":format!("bad request: {}", e),"ts":ts()}); let _ = socket.send(Message::Text(err.to_string())); }
                                }
                            }

                        }
                        Ok(Message::Ping(p)) => { let _ = socket.send(Message::Pong(p)); }
                        Ok(Message::Close(_)) => { eprintln!("[rsb-agent] server closed"); break; }
                        Ok(_) => {}
                        Err(e) => { eprintln!("[rsb-agent] read error: {}", e); break; }
                    }
                }

            }
            Err(e) => { eprintln!("[rsb-agent] connect failed: {}", e); }
        }
        eprintln!("[rsb-agent] reconnecting in 5s...");
        thread::sleep(Duration::from_secs(5));
    }
}

#[cfg(test)]
mod tests {
    use super::is_destructive_command;

    #[test]
    fn detects_common_delete_commands() {
        for command in [
            "del C:\\temp\\file.txt",
            "erase C:\\temp\\file.txt",
            "rm C:\\temp\\file.txt",
            "Remove-Item C:\\temp\\file.txt",
        ] {
            assert!(is_destructive_command(command), "not detected: {command}");
        }
    }

    #[test]
    fn allows_read_only_and_output_commands() {
        for command in [
            "Get-Service | Select-Object -First 10",
            "Write-Output 'service is ready'",
        ] {
            assert!(!is_destructive_command(command), "incorrectly detected: {command}");
        }
    }
}

