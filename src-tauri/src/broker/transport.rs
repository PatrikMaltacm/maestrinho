use std::io::{BufReader, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread::{self, JoinHandle};

use crate::broker::protocol::{
    read_bounded_line, BrokerError, BrokerRequest, BrokerResponse, MAX_IPC_MESSAGE_BYTES,
};
use crate::broker::{generate_short_hex, MessageBroker};

pub struct BrokerServer {
    ipc_addr: String,
    shutdown: Arc<AtomicBool>,
    accept_thread: Option<JoinHandle<()>>,
}

impl BrokerServer {
    pub fn ipc_addr(&self) -> &str {
        &self.ipc_addr
    }

    pub fn start(broker: Arc<MessageBroker>) -> Result<Self, BrokerError> {
        let suffix = generate_short_hex(8)?;
        #[cfg(windows)]
        let ipc_addr = format!(r"\\.\pipe\maestrinho-{suffix}");
        #[cfg(unix)]
        let ipc_addr = std::env::temp_dir()
            .join(format!("maestrinho-{suffix}.sock"))
            .to_string_lossy()
            .into_owned();

        broker.set_ipc_addr(ipc_addr.clone());
        let shutdown = Arc::new(AtomicBool::new(false));
        let accept_thread = start_platform_server(
            ipc_addr.clone(),
            Arc::clone(&shutdown),
            broker,
        )?;

        Ok(Self {
            ipc_addr,
            shutdown,
            accept_thread: Some(accept_thread),
        })
    }

    pub fn stop(&mut self) {
        if self.shutdown.swap(true, Ordering::AcqRel) {
            return;
        }
        wake_accept_loop(&self.ipc_addr);
        if let Some(handle) = self.accept_thread.take() {
            let _ = handle.join();
        }
        #[cfg(unix)]
        {
            let _ = std::fs::remove_file(&self.ipc_addr);
        }
    }
}

impl Drop for BrokerServer {
    fn drop(&mut self) {
        self.stop();
    }
}

fn handle_stream(stream: impl std::io::Read + Write, broker: &MessageBroker) {
    let mut reader = BufReader::new(stream);
    let response = match read_bounded_line(&mut reader, MAX_IPC_MESSAGE_BYTES) {
        Ok(None) => return,
        Ok(Some(line)) => match serde_json::from_str::<BrokerRequest>(&line) {
            Ok(req) => broker.handle_request(req),
            Err(err) => BrokerResponse::failure(BrokerError::InvalidPayload(format!(
                "JSON inválido: {err}"
            ))),
        },
        Err(err) => BrokerResponse::failure(err),
    };

    if let Ok(mut json) = serde_json::to_vec(&response) {
        json.push(b'\n');
        let mut writer = reader.into_inner();
        let _ = writer.write_all(&json);
        let _ = writer.flush();
    }
}

#[cfg(windows)]
fn start_platform_server(
    pipe_name: String,
    shutdown: Arc<AtomicBool>,
    broker: Arc<MessageBroker>,
) -> Result<JoinHandle<()>, BrokerError> {
    use std::fs::File;
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::io::FromRawHandle;
    use std::ffi::OsStr;

    use windows_sys::Win32::Foundation::{
        CloseHandle, ERROR_PIPE_CONNECTED, INVALID_HANDLE_VALUE,
    };
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_FLAG_FIRST_PIPE_INSTANCE, PIPE_ACCESS_DUPLEX,
    };
    use windows_sys::Win32::System::Pipes::{
        ConnectNamedPipe, CreateNamedPipeW, PIPE_READMODE_BYTE, PIPE_REJECT_REMOTE_CLIENTS,
        PIPE_TYPE_BYTE, PIPE_WAIT,
    };

    const PIPE_UNLIMITED_INSTANCES: u32 = 255;

    let wide_name: Vec<u16> = OsStr::new(&pipe_name)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();

    // Verify we can bind the first pipe instance eagerly before returning Ok.
    let create_instance = move |name: &[u16], is_first: bool| -> Result<isize, BrokerError> {
        let open_mode = if is_first {
            PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE
        } else {
            PIPE_ACCESS_DUPLEX
        };
        // SAFETY: `name` is null-terminated UTF-16 and all flags are valid constants.
        let handle = unsafe {
            CreateNamedPipeW(
                name.as_ptr(),
                open_mode,
                PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
                PIPE_UNLIMITED_INSTANCES,
                65_536,
                65_536,
                0,
                std::ptr::null(),
            )
        };
        if handle == INVALID_HANDLE_VALUE {
            return Err(BrokerError::TransportFailed(format!(
                "CreateNamedPipeW falhou para '{pipe_name}': {}",
                std::io::Error::last_os_error()
            )));
        }
        Ok(handle as isize)
    };

    let initial_handle = create_instance(&wide_name, true)?;

    thread::Builder::new()
        .name("broker-pipe-accept".to_string())
        .spawn(move || {
            let mut next_handle = Some(initial_handle);
            loop {
                if shutdown.load(Ordering::Acquire) {
                    if let Some(h) = next_handle.take() {
                        // SAFETY: close owned unused pipe handle on shutdown.
                        unsafe {
                            CloseHandle(h as *mut core::ffi::c_void);
                        }
                    }
                    return;
                }

                let raw = match next_handle.take() {
                    Some(h) => h,
                    None => match create_instance(&wide_name, false) {
                        Ok(h) => h,
                        Err(_) => return,
                    },
                };

                if shutdown.load(Ordering::Acquire) {
                    // SAFETY: close owned unused pipe handle on shutdown.
                    unsafe {
                        CloseHandle(raw as *mut core::ffi::c_void);
                    }
                    return;
                }

                // SAFETY: `raw` is a valid owned named pipe handle created above.
                let connected = unsafe {
                    ConnectNamedPipe(raw as *mut core::ffi::c_void, std::ptr::null_mut())
                };
                let ok = connected != 0
                    || std::io::Error::last_os_error().raw_os_error()
                        == Some(ERROR_PIPE_CONNECTED as i32);

                if !ok {
                    // SAFETY: close failed handle before continuing or exiting.
                    unsafe {
                        CloseHandle(raw as *mut core::ffi::c_void);
                    }
                    if shutdown.load(Ordering::Acquire) {
                        return;
                    }
                    continue;
                }

                // SAFETY: `raw` is an owned, connected pipe handle transferred to File.
                let file = unsafe { File::from_raw_handle(raw as *mut _) };
                if shutdown.load(Ordering::Acquire) {
                    drop(file);
                    return;
                }

                // Pre-create the next listening instance immediately before spawning the worker
                // to minimize transient ERROR_PIPE_BUSY windows under concurrent A2A clients.
                next_handle = create_instance(&wide_name, false).ok();

                let worker_broker = Arc::clone(&broker);
                let _ = thread::Builder::new()
                    .name("broker-pipe-client".to_string())
                    .spawn(move || {
                        handle_stream(file, &worker_broker);
                    });
            }
        })
        .map_err(|err| {
            // SAFETY: thread spawn failed, close the eager initial handle.
            unsafe {
                CloseHandle(initial_handle as *mut core::ffi::c_void);
            }
            BrokerError::TransportFailed(format!("falha ao iniciar accept thread: {err}"))
        })
}

#[cfg(windows)]
fn wake_accept_loop(pipe_name: &str) {
    use std::fs::OpenOptions;
    use std::time::{Duration, Instant};

    use windows_sys::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_PIPE_BUSY};

    let deadline = Instant::now() + Duration::from_secs(1);
    loop {
        match OpenOptions::new().read(true).write(true).open(pipe_name) {
            Ok(_) => return,
            Err(err) if err.raw_os_error() == Some(ERROR_FILE_NOT_FOUND as i32) => return,
            Err(err) if err.raw_os_error() == Some(ERROR_PIPE_BUSY as i32) => {
                if Instant::now() >= deadline {
                    return;
                }
                thread::sleep(Duration::from_millis(2));
            }
            Err(_) => return,
        }
    }
}

#[cfg(unix)]
fn start_platform_server(
    socket_path: String,
    shutdown: Arc<AtomicBool>,
    broker: Arc<MessageBroker>,
) -> Result<JoinHandle<()>, BrokerError> {
    use std::os::unix::fs::PermissionsExt;
    use std::os::unix::net::UnixListener;

    let _ = std::fs::remove_file(&socket_path);
    let listener = UnixListener::bind(&socket_path).map_err(|err| {
        BrokerError::TransportFailed(format!("UnixListener::bind falhou: {err}"))
    })?;
    let _ = std::fs::set_permissions(&socket_path, std::fs::Permissions::from_mode(0o600));

    thread::Builder::new()
        .name("broker-uds-accept".to_string())
        .spawn(move || {
            for incoming in listener.incoming() {
                if shutdown.load(Ordering::Acquire) {
                    break;
                }
                let Ok(stream) = incoming else {
                    continue;
                };
                let worker_broker = Arc::clone(&broker);
                let _ = thread::Builder::new()
                    .name("broker-uds-client".to_string())
                    .spawn(move || {
                        handle_stream(stream, &worker_broker);
                    });
            }
        })
        .map_err(|err| BrokerError::TransportFailed(format!("falha ao iniciar UDS thread: {err}")))
}

#[cfg(unix)]
fn wake_accept_loop(socket_path: &str) {
    use std::os::unix::net::UnixStream;
    let _ = UnixStream::connect(socket_path);
}

#[cfg(windows)]
fn open_named_pipe_with_retry(ipc_addr: &str) -> Result<std::fs::File, BrokerError> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::time::{Duration, Instant};

    use windows_sys::Win32::Foundation::ERROR_PIPE_BUSY;
    use windows_sys::Win32::System::Pipes::WaitNamedPipeW;

    let deadline = Instant::now() + Duration::from_secs(2);
    let wide_name: Vec<u16> = OsStr::new(ipc_addr)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();

    loop {
        match std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(ipc_addr)
        {
            Ok(file) => return Ok(file),
            Err(err) if err.raw_os_error() == Some(ERROR_PIPE_BUSY as i32) => {
                let remaining = deadline.saturating_duration_since(Instant::now());
                if remaining.is_zero() {
                    return Err(BrokerError::TransportFailed(format!(
                        "falha ao conectar no pipe: {err}"
                    )));
                }
                let wait_ms = remaining.as_millis().clamp(1, 200) as u32;
                // SAFETY: `wide_name` is null-terminated UTF-16 and valid for this call.
                let waited = unsafe { WaitNamedPipeW(wide_name.as_ptr(), wait_ms) };
                if waited == 0 {
                    thread::sleep(Duration::from_millis(5).min(remaining));
                }
            }
            Err(err) => {
                return Err(BrokerError::TransportFailed(format!(
                    "falha ao conectar no pipe: {err}"
                )));
            }
        }
    }
}

/// Synchronous client helper used by integration tests and `maestrinho-cli`.
pub fn send_ipc_request(
    ipc_addr: &str,
    request: &BrokerRequest,
) -> Result<BrokerResponse, BrokerError> {
    let mut payload = serde_json::to_vec(request)
        .map_err(|err| BrokerError::InvalidPayload(format!("erro ao serializar request: {err}")))?;
    payload.push(b'\n');

    #[cfg(windows)]
    let mut stream = open_named_pipe_with_retry(ipc_addr)?;

    #[cfg(unix)]
    let mut stream = std::os::unix::net::UnixStream::connect(ipc_addr)
        .map_err(|err| BrokerError::TransportFailed(format!("falha ao conectar no UDS: {err}")))?;

    stream
        .write_all(&payload)
        .map_err(|err| BrokerError::TransportFailed(format!("falha ao enviar request: {err}")))?;
    stream
        .flush()
        .map_err(|err| BrokerError::TransportFailed(format!("falha ao dar flush no IPC: {err}")))?;

    let mut reader = BufReader::new(stream);
    let line = read_bounded_line(&mut reader, MAX_IPC_MESSAGE_BYTES)?
        .ok_or_else(|| BrokerError::TransportFailed("servidor fechou conexão sem resposta".to_string()))?;

    serde_json::from_str::<BrokerResponse>(&line).map_err(|err| {
        BrokerError::TransportFailed(format!("resposta IPC inválida: {err}"))
    })
}
