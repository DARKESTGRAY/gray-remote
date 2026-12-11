# Run on the TARGET Windows PC (the machine to be fixed). No VS Code/Node needed.
# 1) Copy rsb-agent.exe to the target PC
# 2) Run:
$env:RSB_SERVER = "wss://rsb-relay.onrender.com/ws"
# optional: $env:RSB_NAME = $env:COMPUTERNAME
.\rsb-agent.exe --server $env:RSB_SERVER
# It will print SESSION_CODE=xxxxxxxx  -> paste that into the dashboard / RSB_SESSION
