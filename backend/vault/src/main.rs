#[cfg(windows)]
mod dpapi {
    use std::io::{self, Read, Write};
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{
        CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData, CryptUnprotectData,
    };

    fn wipe(bytes: &mut [u8]) {
        for byte in bytes {
            // Volatile writes keep temporary plaintext out of reused allocator buffers.
            unsafe { std::ptr::write_volatile(byte, 0) };
        }
    }

    pub fn run() -> io::Result<()> {
        const LIMIT: u64 = 4 * 1024 * 1024;
        let verb = std::env::args().nth(1).unwrap_or_default();
        if verb != "protect" && verb != "unprotect" {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "Invalid operation"));
        }
        let mut bytes = Vec::new();
        io::stdin().lock().take(LIMIT + 1).read_to_end(&mut bytes)?;
        if bytes.is_empty() || bytes.len() as u64 > LIMIT {
            wipe(&mut bytes);
            return Err(io::Error::new(io::ErrorKind::InvalidData, "Invalid input length"));
        }
        let input = CRYPT_INTEGER_BLOB { cbData: bytes.len() as u32, pbData: bytes.as_mut_ptr() };
        let mut output = CRYPT_INTEGER_BLOB { cbData: 0, pbData: null_mut() };
        let success = unsafe {
            if verb == "protect" {
                CryptProtectData(&input, null(), null(), null(), null(), CRYPTPROTECT_UI_FORBIDDEN, &mut output)
            } else {
                CryptUnprotectData(&input, null_mut(), null(), null(), null(), CRYPTPROTECT_UI_FORBIDDEN, &mut output)
            }
        };
        wipe(&mut bytes);
        if success == 0 || output.pbData.is_null() {
            return Err(io::Error::last_os_error());
        }
        let output_bytes = unsafe { std::slice::from_raw_parts_mut(output.pbData, output.cbData as usize) };
        let result = io::stdout().lock().write_all(output_bytes);
        wipe(output_bytes);
        unsafe { LocalFree(output.pbData.cast()) };
        result
    }
}

fn main() {
    #[cfg(windows)]
    if dpapi::run().is_err() {
        eprintln!("AXHub Windows credential operation failed");
        std::process::exit(1);
    }
    #[cfg(not(windows))]
    {
        eprintln!("AXHub DPAPI helper is only available on Windows");
        std::process::exit(1);
    }
}
