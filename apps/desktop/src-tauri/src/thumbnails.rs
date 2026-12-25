//! 检测当前电脑上 3D / CAD 文件格式所引用的系统缩略图处理程序。
//!
//! - Windows：读取注册表中的 `ShellEx\{e357fccd-a995-4576-b01f-234630154e96}` (`IThumbnailProvider`)
//!   与 `{BB2E617C-0920-11d1-9A0B-00C04FC2D6C1}` (`IExtractImage`)，解析 CLSID / PackagedCom 与 DLL 版本信息。
//! - Linux：扫描 `thumbnailers/*.thumbnailer` 并按 MIME 类型匹配。
//! - macOS：查询 `pluginkit` 报告的 QuickLook Thumbnail 扩展。

use serde::Serialize;
use std::path::Path;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThumbnailHandlerInfo {
    pub program: String,
    pub description: Option<String>,
    pub company: Option<String>,
    pub binary_path: Option<String>,
    pub file_exists: bool,
    pub clsid: Option<String>,
    pub kind: String,
    pub source: &'static str,
    pub source_detail: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FormatThumbnailEntry {
    pub ext: String,
    pub label: string_or_static::Str,
    pub category: &'static str,
    pub supported_by_app: bool,
    pub prog_id: Option<String>,
    pub active: Option<ThumbnailHandlerInfo>,
    pub alternates: Vec<ThumbnailHandlerInfo>,
}

mod string_or_static {
    pub type Str = &'static str;
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThumbnailInspection {
    pub platform: &'static str,
    pub entries: Vec<FormatThumbnailEntry>,
}

struct FormatSpec {
    ext: &'static str,
    label: &'static str,
    category: &'static str,
    supported_by_app: bool,
}

const FORMAT_SPECS: &[FormatSpec] = &[
    // ── CAD（ShibaLens 原生支持）──
    FormatSpec { ext: ".step", label: "STEP", category: "cad", supported_by_app: true },
    FormatSpec { ext: ".stp", label: "STEP", category: "cad", supported_by_app: true },
    FormatSpec { ext: ".iges", label: "IGES", category: "cad", supported_by_app: true },
    FormatSpec { ext: ".igs", label: "IGES", category: "cad", supported_by_app: true },
    FormatSpec { ext: ".brep", label: "BREP", category: "cad", supported_by_app: true },
    FormatSpec { ext: ".brp", label: "BREP", category: "cad", supported_by_app: true },
    FormatSpec { ext: ".3dm", label: "Rhino 3DM", category: "cad", supported_by_app: true },
    FormatSpec { ext: ".ifc", label: "IFC (BIM)", category: "cad", supported_by_app: true },
    FormatSpec { ext: ".dwg", label: "AutoCAD DWG", category: "cad", supported_by_app: true },
    FormatSpec { ext: ".dxf", label: "AutoCAD DXF", category: "cad", supported_by_app: true },
    // ── CAD（常见专业软件格式）──
    FormatSpec { ext: ".sldprt", label: "SolidWorks Part", category: "cad", supported_by_app: false },
    FormatSpec { ext: ".sldasm", label: "SolidWorks Assembly", category: "cad", supported_by_app: false },
    FormatSpec { ext: ".slddrw", label: "SolidWorks Drawing", category: "cad", supported_by_app: false },
    FormatSpec { ext: ".ipt", label: "Inventor Part", category: "cad", supported_by_app: false },
    FormatSpec { ext: ".iam", label: "Inventor Assembly", category: "cad", supported_by_app: false },
    FormatSpec { ext: ".prt", label: "NX / Creo Part", category: "cad", supported_by_app: false },
    FormatSpec { ext: ".asm", label: "Creo / NX Assembly", category: "cad", supported_by_app: false },
    FormatSpec { ext: ".catpart", label: "CATIA Part", category: "cad", supported_by_app: false },
    FormatSpec { ext: ".catproduct", label: "CATIA Product", category: "cad", supported_by_app: false },
    FormatSpec { ext: ".f3d", label: "Fusion 360", category: "cad", supported_by_app: false },
    FormatSpec { ext: ".x_t", label: "Parasolid", category: "cad", supported_by_app: false },
    FormatSpec { ext: ".x_b", label: "Parasolid Binary", category: "cad", supported_by_app: false },
    FormatSpec { ext: ".sat", label: "ACIS SAT", category: "cad", supported_by_app: false },
    FormatSpec { ext: ".fcstd", label: "FreeCAD", category: "cad", supported_by_app: false },
    // ── 3D（ShibaLens 原生支持）──
    FormatSpec { ext: ".skp", label: "SketchUp", category: "3d", supported_by_app: true },
    FormatSpec { ext: ".glb", label: "glTF Binary", category: "3d", supported_by_app: true },
    FormatSpec { ext: ".gltf", label: "glTF", category: "3d", supported_by_app: true },
    FormatSpec { ext: ".usd", label: "OpenUSD", category: "3d", supported_by_app: true },
    FormatSpec { ext: ".usdz", label: "USDZ", category: "3d", supported_by_app: true },
    FormatSpec { ext: ".obj", label: "Wavefront OBJ", category: "3d", supported_by_app: true },
    FormatSpec { ext: ".stl", label: "STL", category: "3d", supported_by_app: true },
    FormatSpec { ext: ".fbx", label: "Autodesk FBX", category: "3d", supported_by_app: true },
    FormatSpec { ext: ".dae", label: "Collada DAE", category: "3d", supported_by_app: true },
    FormatSpec { ext: ".3mf", label: "3MF", category: "3d", supported_by_app: true },
    FormatSpec { ext: ".ply", label: "PLY", category: "3d", supported_by_app: true },
    FormatSpec { ext: ".pcd", label: "PCD Point Cloud", category: "3d", supported_by_app: true },
    FormatSpec { ext: ".xyz", label: "XYZ Point Cloud", category: "3d", supported_by_app: true },
    FormatSpec { ext: ".3ds", label: "3ds Max 3DS", category: "3d", supported_by_app: true },
    FormatSpec { ext: ".amf", label: "AMF", category: "3d", supported_by_app: true },
    FormatSpec { ext: ".wrl", label: "VRML", category: "3d", supported_by_app: true },
    // ── 3D（常见三维软件格式）──
    FormatSpec { ext: ".blend", label: "Blender", category: "3d", supported_by_app: false },
    FormatSpec { ext: ".max", label: "3ds Max", category: "3d", supported_by_app: false },
    FormatSpec { ext: ".ma", label: "Maya ASCII", category: "3d", supported_by_app: false },
    FormatSpec { ext: ".mb", label: "Maya Binary", category: "3d", supported_by_app: false },
    FormatSpec { ext: ".c4d", label: "Cinema 4D", category: "3d", supported_by_app: false },
    FormatSpec { ext: ".abc", label: "Alembic", category: "3d", supported_by_app: false },
    FormatSpec { ext: ".bip", label: "KeyShot", category: "3d", supported_by_app: false },
    FormatSpec { ext: ".ztl", label: "ZBrush", category: "3d", supported_by_app: false },
];

#[cfg(any(target_os = "windows", test))]
const GENERIC_DIRS: &[&str] = &[
    "bin",
    "system",
    "system32",
    "syswow64",
    "sysres",
    "common files",
    "program files",
    "program files (x86)",
    "appdata",
    "local",
    "roaming",
    "thumbnail",
    "thumbnails",
    "applications",
    "thumbnail_viewer",
    "nxbin",
    "x64",
    "x86",
    "win64",
    "release",
    "debug",
    "shared",
];

#[cfg(any(target_os = "windows", test))]
fn clean_server_path_with_expander<F>(raw: &str, expand_env: F) -> String
where
    F: Fn(&str) -> String,
{
    let expanded = expand_env(raw.trim()).replace('/', "\\");
    let trimmed = expanded.trim();
    if let Some(rest) = trimmed.strip_prefix('"') {
        if let Some(end) = rest.find('"') {
            return rest[..end].trim().to_string();
        }
    }
    if Path::new(trimmed).is_file() {
        return trimmed.to_string();
    }
    let lower = trimmed.to_ascii_lowercase();
    for ext in [".dll", ".exe"] {
        let mut search_from = 0;
        while let Some(idx) = lower[search_from..].find(ext) {
            let end = search_from + idx + ext.len();
            if end == trimmed.len() {
                return trimmed.to_string();
            }
            if trimmed[end..].starts_with(char::is_whitespace) {
                return trimmed[..end].trim().to_string();
            }
            search_from = end;
        }
    }
    trimmed.to_string()
}

#[cfg(any(target_os = "windows", test))]
fn derive_program_name(
    product_name: Option<&str>,
    file_description: Option<&str>,
    binary_path: Option<&str>,
    clsid_name: Option<&str>,
    clsid: &str,
) -> String {
    let clean_opt = |s: Option<&str>| -> Option<String> {
        s.map(str::trim)
            .filter(|v| !v.is_empty())
            .map(ToOwned::to_owned)
    };

    let dll_name = binary_path
        .and_then(|p| Path::new(p).file_name().and_then(|n| n.to_str()))
        .map(str::trim)
        .filter(|v| !v.is_empty());
    let dll_stem = binary_path
        .and_then(|p| Path::new(p).file_stem().and_then(|n| n.to_str()))
        .map(str::trim)
        .filter(|v| !v.is_empty());

    let prod = clean_opt(product_name);
    let desc = clean_opt(file_description);

    if let Some(ref p) = prod {
        let same_as_file = dll_name.is_some_and(|n| p.eq_ignore_ascii_case(n))
            || dll_stem.is_some_and(|s| p.eq_ignore_ascii_case(s));
        if !same_as_file || desc.is_none() {
            return p.clone();
        }
    }

    if let Some(d) = desc {
        return d;
    }

    if let Some(path_str) = binary_path {
        let mut cur = Path::new(path_str).parent();
        while let Some(dir) = cur {
            if let Some(name) = dir.file_name().and_then(|n| n.to_str()) {
                let lower = name.trim().to_ascii_lowercase();
                if !lower.is_empty() && !GENERIC_DIRS.contains(&lower.as_str()) {
                    return name.trim().to_string();
                }
            }
            cur = dir.parent();
        }
    }

    if let Some(name) = clean_opt(clsid_name) {
        return name;
    }

    if let Some(file) = dll_name {
        return file.to_string();
    }

    clsid.to_string()
}

// ───────────────────────── Windows ─────────────────────────

#[cfg(target_os = "windows")]
mod platform_impl {
    use super::*;
    use std::collections::{HashMap, HashSet};
    use std::ffi::OsStr;
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    use std::ptr;
    use winreg::{enums::*, RegKey};

    const THUMB_PROVIDER_GUID: &str = "{e357fccd-a995-4576-b01f-234630154e96}";
    const EXTRACT_IMAGE_GUID: &str = "{BB2E617C-0920-11d1-9A0B-00C04FC2D6C1}";

    #[link(name = "kernel32")]
    extern "system" {
        fn ExpandEnvironmentStringsW(lpSrc: *const u16, lpDst: *mut u16, nSize: u32) -> u32;
    }

    #[link(name = "version")]
    extern "system" {
        fn GetFileVersionInfoSizeW(lptstrFilename: *const u16, lpdwHandle: *mut u32) -> u32;
        fn GetFileVersionInfoW(
            lptstrFilename: *const u16,
            dwHandle: u32,
            dwLen: u32,
            lpData: *mut u8,
        ) -> i32;
        fn VerQueryValueW(
            pBlock: *const u8,
            lpSubBlock: *const u16,
            lplpBuffer: *mut *const u8,
            puLen: *mut u32,
        ) -> i32;
    }

    fn to_wide(s: &str) -> Vec<u16> {
        OsStr::new(s).encode_wide().chain(Some(0)).collect()
    }

    fn expand_env_strings(input: &str) -> String {
        if !input.contains('%') {
            return input.to_string();
        }
        let wide = to_wide(input);
        unsafe {
            let needed = ExpandEnvironmentStringsW(wide.as_ptr(), ptr::null_mut(), 0);
            if needed == 0 {
                return input.to_string();
            }
            let mut buf = vec![0u16; needed as usize];
            let written = ExpandEnvironmentStringsW(wide.as_ptr(), buf.as_mut_ptr(), needed);
            if written == 0 {
                return input.to_string();
            }
            let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
            std::ffi::OsString::from_wide(&buf[..len])
                .to_string_lossy()
                .into_owned()
        }
    }

    #[derive(Default)]
    struct PeVersionInfo {
        product_name: Option<String>,
        file_description: Option<String>,
        company_name: Option<String>,
    }

    fn query_version_string(block: &[u8], sub_block: &str) -> Option<String> {
        let wide_sub = to_wide(sub_block);
        let mut ptr_out: *const u8 = ptr::null();
        let mut len: u32 = 0;
        let ok = unsafe { VerQueryValueW(block.as_ptr(), wide_sub.as_ptr(), &mut ptr_out, &mut len) };
        if ok == 0 || ptr_out.is_null() || len == 0 {
            return None;
        }
        let slice = unsafe { std::slice::from_raw_parts(ptr_out as *const u16, len as usize) };
        let nul = slice.iter().position(|&c| c == 0).unwrap_or(slice.len());
        let text = String::from_utf16_lossy(&slice[..nul]).trim().to_string();
        if text.is_empty() {
            None
        } else {
            Some(text)
        }
    }

    fn read_pe_version_info(path: &str) -> PeVersionInfo {
        let mut info = PeVersionInfo::default();
        let wide_path = to_wide(path);
        let mut handle: u32 = 0;
        let size = unsafe { GetFileVersionInfoSizeW(wide_path.as_ptr(), &mut handle) };
        if size == 0 {
            return info;
        }
        let mut buf = vec![0u8; size as usize];
        let ok = unsafe { GetFileVersionInfoW(wide_path.as_ptr(), 0, size, buf.as_mut_ptr()) };
        if ok == 0 {
            return info;
        }

        let mut codepages: Vec<(u16, u16)> = Vec::new();
        let trans_sub = to_wide("\\VarFileInfo\\Translation");
        let mut trans_ptr: *const u8 = ptr::null();
        let mut trans_bytes: u32 = 0;
        if unsafe {
            VerQueryValueW(
                buf.as_ptr(),
                trans_sub.as_ptr(),
                &mut trans_ptr,
                &mut trans_bytes,
            )
        } != 0
            && !trans_ptr.is_null()
            && trans_bytes >= 4
        {
            let count = (trans_bytes as usize) / 4;
            let pairs = unsafe { std::slice::from_raw_parts(trans_ptr as *const [u16; 2], count) };
            for &[lang, cp] in pairs {
                codepages.push((lang, cp));
            }
        }
        for fallback in [
            (0x0409u16, 0x04b0u16),
            (0x0409, 0x04e4),
            (0x0804, 0x04b0),
            (0x0000, 0x04b0),
        ] {
            if !codepages.contains(&fallback) {
                codepages.push(fallback);
            }
        }

        for (lang, cp) in codepages {
            let prefix = format!("\\StringFileInfo\\{lang:04x}{cp:04x}");
            if info.product_name.is_none() {
                info.product_name = query_version_string(&buf, &format!("{prefix}\\ProductName"));
            }
            if info.file_description.is_none() {
                info.file_description =
                    query_version_string(&buf, &format!("{prefix}\\FileDescription"));
            }
            if info.company_name.is_none() {
                info.company_name = query_version_string(&buf, &format!("{prefix}\\CompanyName"));
            }
            if info.product_name.is_some()
                && info.file_description.is_some()
                && info.company_name.is_some()
            {
                break;
            }
        }
        info
    }

    fn read_value_str(root: &RegKey, subkey: &str, name: &str) -> Option<String> {
        let key = root.open_subkey_with_flags(subkey, KEY_READ).ok()?;
        let val: String = key.get_value(name).ok()?;
        let trimmed = val.trim().to_string();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed)
        }
    }

    fn read_default_str(root: &RegKey, subkey: &str) -> Option<String> {
        read_value_str(root, subkey, "")
    }

    fn read_shellex_clsid(hkcr: &RegKey, key_path: &str, guid: &str) -> Option<String> {
        let path = format!("{key_path}\\ShellEx\\{guid}");
        read_default_str(hkcr, &path)
    }

    fn read_user_choice_prog_id(hkcu: &RegKey, ext: &str) -> Option<String> {
        let latest = format!(
            "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\{ext}\\UserChoiceLatest\\ProgId"
        );
        if let Some(p) = read_value_str(hkcu, &latest, "ProgId") {
            return Some(p);
        }
        let legacy = format!(
            "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\{ext}\\UserChoice"
        );
        read_value_str(hkcu, &legacy, "ProgId")
    }

    #[derive(Clone)]
    struct ResolvedClsid {
        clsid: String,
        program: String,
        description: Option<String>,
        company: Option<String>,
        binary_path: Option<String>,
        file_exists: bool,
    }

    fn resolve_packaged_com_dll(hkcr: &RegKey, hkcu: &RegKey, clsid: &str) -> Option<String> {
        let idx_path = format!("PackagedCom\\ClassIndex\\{clsid}");
        let idx_key = hkcr.open_subkey_with_flags(&idx_path, KEY_READ).ok()?;
        let pkg = idx_key.enum_keys().filter_map(Result::ok).next()?;
        let class_path = format!("PackagedCom\\Package\\{pkg}\\Class\\{clsid}");
        let dll_rel = read_value_str(hkcr, &class_path, "DllPath")?;
        let cleaned = dll_rel.replace('/', "\\");
        if Path::new(&cleaned).is_absolute() {
            return Some(cleaned);
        }
        let pkg_repo = format!(
            "Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\Repository\\Packages\\{pkg}"
        );
        if let Some(root_dir) = read_value_str(hkcu, &pkg_repo, "PackageRootFolder") {
            let joined = Path::new(&root_dir).join(&cleaned);
            return Some(joined.to_string_lossy().into_owned());
        }
        Some(cleaned)
    }

    fn resolve_clsid(
        hkcr: &RegKey,
        hkcu: &RegKey,
        cache: &mut HashMap<String, ResolvedClsid>,
        clsid_raw: &str,
    ) -> ResolvedClsid {
        let norm = clsid_raw.trim().to_ascii_lowercase();
        if let Some(cached) = cache.get(&norm) {
            return cached.clone();
        }

        let mut clsid_name = None;
        let mut raw_server = None;

        for base in [
            format!("CLSID\\{clsid_raw}"),
            format!("WOW6432Node\\CLSID\\{clsid_raw}"),
        ] {
            if clsid_name.is_none() {
                clsid_name = read_default_str(hkcr, &base);
            }
            if raw_server.is_none() {
                raw_server = read_default_str(hkcr, &format!("{base}\\InprocServer32"))
                    .or_else(|| read_default_str(hkcr, &format!("{base}\\LocalServer32")));
            }
            if raw_server.is_some() {
                break;
            }
        }

        if raw_server.is_none() {
            raw_server = resolve_packaged_com_dll(hkcr, hkcu, clsid_raw);
        }

        let binary_path = raw_server
            .as_deref()
            .map(|r| clean_server_path_with_expander(r, expand_env_strings))
            .filter(|s| !s.is_empty());

        let file_exists = binary_path
            .as_deref()
            .is_some_and(|p| Path::new(p).is_file());

        let pe = if file_exists {
            binary_path
                .as_deref()
                .map(read_pe_version_info)
                .unwrap_or_default()
        } else {
            PeVersionInfo::default()
        };

        let program = derive_program_name(
            pe.product_name.as_deref(),
            pe.file_description.as_deref(),
            binary_path.as_deref(),
            clsid_name.as_deref(),
            clsid_raw,
        );

        let description = pe.file_description.or(clsid_name);
        let resolved = ResolvedClsid {
            clsid: clsid_raw.trim().to_string(),
            program,
            description,
            company: pe.company_name,
            binary_path,
            file_exists,
        };
        cache.insert(norm, resolved.clone());
        resolved
    }

    fn build_handler(
        resolved: &ResolvedClsid,
        kind: &str,
        source: &'static str,
        source_detail: Option<String>,
    ) -> ThumbnailHandlerInfo {
        ThumbnailHandlerInfo {
            program: resolved.program.clone(),
            description: resolved.description.clone(),
            company: resolved.company.clone(),
            binary_path: resolved.binary_path.clone(),
            file_exists: resolved.file_exists,
            clsid: Some(resolved.clsid.clone()),
            kind: kind.to_string(),
            source,
            source_detail,
        }
    }

    fn collect_open_with_progids(hkcr: &RegKey, hkcu: &RegKey, ext: &str) -> Vec<String> {
        let mut out = Vec::new();
        let mut seen = HashSet::new();
        let mut push_prog = |name: String| {
            let trimmed = name.trim().to_string();
            if trimmed.is_empty() {
                return;
            }
            let low = trimmed.to_ascii_lowercase();
            if seen.insert(low) {
                out.push(trimmed);
            }
        };

        let hkcu_owp = format!(
            "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\{ext}\\OpenWithProgids"
        );
        if let Ok(key) = hkcu.open_subkey_with_flags(&hkcu_owp, KEY_READ) {
            for (name, _) in key.enum_values().filter_map(Result::ok) {
                push_prog(name);
            }
        }

        let hkcr_owp = format!("{ext}\\OpenWithProgids");
        if let Ok(key) = hkcr.open_subkey_with_flags(&hkcr_owp, KEY_READ) {
            for (name, _) in key.enum_values().filter_map(Result::ok) {
                push_prog(name);
            }
        }

        if let Ok(key) = hkcr.open_subkey_with_flags(ext, KEY_READ) {
            for sub in key.enum_keys().filter_map(Result::ok) {
                let low = sub.to_ascii_lowercase();
                if matches!(
                    low.as_str(),
                    "shellex" | "openwithprogids" | "openwithlist" | "persistenthandler" | "shellnew"
                ) {
                    continue;
                }
                push_prog(sub);
            }
        }

        out
    }

    pub fn inspect() -> ThumbnailInspection {
        let hkcr = RegKey::predef(HKEY_CLASSES_ROOT);
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let mut clsid_cache: HashMap<String, ResolvedClsid> = HashMap::new();

        let wildcard_hit = read_shellex_clsid(&hkcr, "*", THUMB_PROVIDER_GUID)
            .map(|c| ("HKCR\\*", resolve_clsid(&hkcr, &hkcu, &mut clsid_cache, &c)))
            .or_else(|| {
                read_shellex_clsid(&hkcr, "AllFilesystemObjects", THUMB_PROVIDER_GUID).map(|c| {
                    (
                        "HKCR\\AllFilesystemObjects",
                        resolve_clsid(&hkcr, &hkcu, &mut clsid_cache, &c),
                    )
                })
            });

        let mut entries = Vec::with_capacity(FORMAT_SPECS.len());

        for spec in FORMAT_SPECS {
            let ext = spec.ext;
            let uc_prog = read_user_choice_prog_id(&hkcu, ext);
            let def_prog = read_default_str(&hkcr, ext);
            let prog_id = uc_prog.clone().or_else(|| def_prog.clone());
            let perceived = read_value_str(&hkcr, ext, "PerceivedType");

            let mut hits: Vec<ThumbnailHandlerInfo> = Vec::new();
            let mut seen_clsids: HashSet<String> = HashSet::new();

            let mut push_hit = |clsid: Option<String>,
                                kind: &str,
                                source: &'static str,
                                detail: String| {
                let Some(clsid) = clsid else {
                    return;
                };
                let key = clsid.trim().to_ascii_lowercase();
                if !seen_clsids.insert(key) {
                    return;
                }
                let resolved = resolve_clsid(&hkcr, &hkcu, &mut clsid_cache, &clsid);
                hits.push(build_handler(&resolved, kind, source, Some(detail)));
            };

            // 1. 特定扩展名/关联路径上的 IThumbnailProvider，其次 IExtractImage
            for (guid, kind) in [
                (THUMB_PROVIDER_GUID, "IThumbnailProvider"),
                (EXTRACT_IMAGE_GUID, "IExtractImage"),
            ] {
                push_hit(
                    read_shellex_clsid(&hkcr, ext, guid),
                    kind,
                    "extension",
                    format!("HKCR\\{ext}"),
                );
                if let Some(ref uc) = uc_prog {
                    push_hit(read_shellex_clsid(&hkcr, uc, guid), kind, "userChoice", uc.clone());
                }
                if let Some(ref def) = def_prog {
                    if uc_prog
                        .as_deref()
                        .is_none_or(|uc| !uc.eq_ignore_ascii_case(def))
                    {
                        push_hit(read_shellex_clsid(&hkcr, def, guid), kind, "progId", def.clone());
                    }
                }
                let sys_ext = format!("SystemFileAssociations\\{ext}");
                push_hit(
                    read_shellex_clsid(&hkcr, &sys_ext, guid),
                    kind,
                    "systemAssoc",
                    sys_ext,
                );
                if let Some(ref pt) = perceived {
                    let sys_pt = format!("SystemFileAssociations\\{pt}");
                    push_hit(
                        read_shellex_clsid(&hkcr, &sys_pt, guid),
                        kind,
                        "systemAssoc",
                        sys_pt,
                    );
                }
            }

            // 2. OpenWithProgids 与扩展名子键中的备选 ProgID
            for cand in collect_open_with_progids(&hkcr, &hkcu, ext) {
                let is_primary = uc_prog
                    .as_deref()
                    .is_some_and(|u| u.eq_ignore_ascii_case(&cand))
                    || def_prog
                        .as_deref()
                        .is_some_and(|d| d.eq_ignore_ascii_case(&cand));
                if is_primary {
                    continue;
                }
                push_hit(
                    read_shellex_clsid(&hkcr, &cand, THUMB_PROVIDER_GUID),
                    "IThumbnailProvider",
                    "openWith",
                    cand.clone(),
                );
                push_hit(
                    read_shellex_clsid(&hkcr, &cand, EXTRACT_IMAGE_GUID),
                    "IExtractImage",
                    "openWith",
                    cand,
                );
            }

            let mut iter = hits.into_iter();
            let active = iter.next().or_else(|| {
                wildcard_hit.as_ref().map(|(src_detail, resolved)| {
                    build_handler(
                        resolved,
                        "IThumbnailProvider",
                        "wildcard",
                        Some((*src_detail).to_string()),
                    )
                })
            });
            let alternates: Vec<ThumbnailHandlerInfo> = iter.collect();

            entries.push(FormatThumbnailEntry {
                ext: ext.to_string(),
                label: spec.label,
                category: spec.category,
                supported_by_app: spec.supported_by_app,
                prog_id,
                active,
                alternates,
            });
        }

        ThumbnailInspection {
            platform: "windows",
            entries,
        }
    }
}

// ───────────────────────── Linux ─────────────────────────

#[cfg(target_os = "linux")]
mod platform_impl {
    use super::*;
    use std::collections::HashMap;
    use std::fs;
    use std::path::PathBuf;

    fn mime_for_ext(ext: &str) -> &'static [&'static str] {
        match ext {
            ".step" | ".stp" => &["model/step", "application/step", "application/sla"],
            ".iges" | ".igs" => &["model/iges", "application/iges"],
            ".dwg" => &["image/vnd.dwg", "application/acad", "application/x-dwg"],
            ".dxf" => &["image/vnd.dxf", "application/dxf", "application/x-dxf"],
            ".stl" => &["model/stl", "application/sla", "application/vnd.ms-pki.stl"],
            ".obj" => &["model/obj", "application/x-tgif"],
            ".glb" => &["model/gltf-binary"],
            ".gltf" => &["model/gltf+json"],
            ".3mf" => &["model/3mf", "application/vnd.ms-package.3dmanufacturing-3dmodel+xml"],
            ".ply" => &["application/x-ply", "model/ply"],
            ".dae" => &["model/vnd.collada+xml"],
            ".fbx" => &["application/octet-stream", "model/fbx"],
            ".wrl" => &["model/vrml", "x-world/x-vrml"],
            ".blend" => &["application/x-blender"],
            ".fcstd" => &["application/x-extension-fcstd", "application/x-freecad"],
            ".3ds" => &["image/x-3ds", "application/x-3ds"],
            _ => &[],
        }
    }

    pub fn inspect() -> ThumbnailInspection {
        let mut dirs = vec![PathBuf::from("/usr/share/thumbnailers")];
        if let Ok(xdg) = std::env::var("XDG_DATA_HOME") {
            if !xdg.trim().is_empty() {
                dirs.push(PathBuf::from(xdg).join("thumbnailers"));
            }
        } else if let Ok(home) = std::env::var("HOME") {
            if !home.trim().is_empty() {
                dirs.push(PathBuf::from(home).join(".local/share/thumbnailers"));
            }
        }

        let mut by_mime: HashMap<String, Vec<ThumbnailHandlerInfo>> = HashMap::new();

        for dir in dirs {
            let Ok(read) = fs::read_dir(&dir) else {
                continue;
            };
            for entry in read.filter_map(Result::ok) {
                let path = entry.path();
                if path.extension().and_then(|e| e.to_str()) != Some("thumbnailer") {
                    continue;
                }
                let Ok(text) = fs::read_to_string(&path) else {
                    continue;
                };
                let mut exec_line = None;
                let mut mimes = Vec::new();
                let mut in_section = false;
                for line in text.lines().map(str::trim) {
                    if line.starts_with('[') {
                        in_section = line == "[Thumbnailer Entry]";
                        continue;
                    }
                    if !in_section || line.is_empty() || line.starts_with('#') {
                        continue;
                    }
                    if let Some(rest) = line.strip_prefix("Exec=") {
                        exec_line = Some(rest.trim().to_string());
                    } else if let Some(rest) = line.strip_prefix("MimeType=") {
                        mimes.extend(
                            rest.split(';')
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                                .map(|s| s.to_ascii_lowercase()),
                        );
                    }
                }
                let Some(exec) = exec_line else {
                    continue;
                };
                let bin = exec.split_whitespace().next().unwrap_or(&exec);
                let program = Path::new(bin)
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or(bin)
                    .to_string();
                let file_exists = Path::new(bin).is_file()
                    || std::env::var_os("PATH").is_some_and(|p| {
                        std::env::split_paths(&p).any(|d| d.join(bin).is_file())
                    });
                let info = ThumbnailHandlerInfo {
                    program,
                    description: Some(exec),
                    company: None,
                    binary_path: Some(path.to_string_lossy().into_owned()),
                    file_exists,
                    clsid: None,
                    kind: "Thumbnailer".to_string(),
                    source: "thumbnailer",
                    source_detail: path
                        .file_name()
                        .and_then(|n| n.to_str())
                        .map(ToOwned::to_owned),
                };
                for m in mimes {
                    by_mime.entry(m).or_default().push(info.clone());
                }
            }
        }

        let entries = FORMAT_SPECS
            .iter()
            .map(|spec| {
                let mut matches = Vec::new();
                for mime in mime_for_ext(spec.ext) {
                    if let Some(list) = by_mime.get(*mime) {
                        for item in list {
                            if !matches
                                .iter()
                                .any(|x: &ThumbnailHandlerInfo| x.program == item.program)
                            {
                                matches.push(item.clone());
                            }
                        }
                    }
                }
                let mut iter = matches.into_iter();
                let active = iter.next();
                let alternates = iter.collect();
                FormatThumbnailEntry {
                    ext: spec.ext.to_string(),
                    label: spec.label,
                    category: spec.category,
                    supported_by_app: spec.supported_by_app,
                    prog_id: None,
                    active,
                    alternates,
                }
            })
            .collect();

        ThumbnailInspection {
            platform: "linux",
            entries,
        }
    }
}

// ───────────────────────── macOS ─────────────────────────

#[cfg(target_os = "macos")]
mod platform_impl {
    use super::*;
    use std::process::Command;

    struct PluginHit {
        name: String,
        bundle_id: String,
        path: Option<String>,
        plist_text: String,
    }

    pub fn inspect() -> ThumbnailInspection {
        let mut plugins: Vec<PluginHit> = Vec::new();
        if let Ok(out) = Command::new("pluginkit")
            .args(["-m", "-v", "-i", "com.apple.quicklook.thumbnail"])
            .output()
        {
            let stdout = String::from_utf8_lossy(&out.stdout);
            for line in stdout.lines() {
                let trimmed = line.trim();
                if trimmed.is_empty() || trimmed.starts_with("Matching") {
                    continue;
                }
                let appex_path = trimmed
                    .split_whitespace()
                    .find(|tok| tok.ends_with(".appex"))
                    .map(ToOwned::to_owned);
                let bundle_id = trimmed
                    .split_whitespace()
                    .find(|tok| tok.contains('.') && !tok.ends_with(".appex"))
                    .unwrap_or(trimmed)
                    .to_string();
                let plist_text = appex_path
                    .as_deref()
                    .and_then(|p| std::fs::read_to_string(Path::new(p).join("Contents/Info.plist")).ok())
                    .unwrap_or_default()
                    .to_ascii_lowercase();
                let name = appex_path
                    .as_deref()
                    .and_then(|p| Path::new(p).file_stem().and_then(|s| s.to_str()))
                    .unwrap_or(&bundle_id)
                    .to_string();
                plugins.push(PluginHit {
                    name,
                    bundle_id,
                    path: appex_path,
                    plist_text,
                });
            }
        }

        let entries = FORMAT_SPECS
            .iter()
            .map(|spec| {
                let ext_bare = spec.ext.trim_start_matches('.');
                let mut hits = Vec::new();
                for p in &plugins {
                    let is_apple_scenekit = p.bundle_id.contains("scenekit")
                        && matches!(ext_bare, "usdz" | "usd" | "dae" | "obj" | "stl" | "ply" | "abc");
                    let plist_mentions_ext = !p.plist_text.is_empty()
                        && (p.plist_text.contains(&format!("<string>{ext_bare}</string>"))
                            || p.plist_text.contains(&format!(".{ext_bare}")));
                    if is_apple_scenekit || plist_mentions_ext {
                        hits.push(ThumbnailHandlerInfo {
                            program: p.name.clone(),
                            description: Some(p.bundle_id.clone()),
                            company: None,
                            binary_path: p.path.clone(),
                            file_exists: p.path.as_deref().is_some_and(|x| Path::new(x).exists()),
                            clsid: None,
                            kind: "QuickLook".to_string(),
                            source: "quicklook",
                            source_detail: Some(p.bundle_id.clone()),
                        });
                    }
                }
                let mut iter = hits.into_iter();
                let active = iter.next();
                let alternates = iter.collect();
                FormatThumbnailEntry {
                    ext: spec.ext.to_string(),
                    label: spec.label,
                    category: spec.category,
                    supported_by_app: spec.supported_by_app,
                    prog_id: None,
                    active,
                    alternates,
                }
            })
            .collect();

        ThumbnailInspection {
            platform: "macos",
            entries,
        }
    }
}

#[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
mod platform_impl {
    use super::*;

    pub fn inspect() -> ThumbnailInspection {
        ThumbnailInspection {
            platform: "unsupported",
            entries: FORMAT_SPECS
                .iter()
                .map(|spec| FormatThumbnailEntry {
                    ext: spec.ext.to_string(),
                    label: spec.label,
                    category: spec.category,
                    supported_by_app: spec.supported_by_app,
                    prog_id: None,
                    active: None,
                    alternates: Vec::new(),
                })
                .collect(),
        }
    }
}

pub fn inspect_thumbnails_sync() -> ThumbnailInspection {
    platform_impl::inspect()
}

#[tauri::command]
pub async fn inspect_thumbnails() -> Result<ThumbnailInspection, String> {
    tauri::async_runtime::spawn_blocking(inspect_thumbnails_sync)
        .await
        .map_err(|e| format!("Failed to inspect thumbnail handlers: {e}"))
}

#[tauri::command]
pub fn reveal_in_folder(path: String) -> Result<(), String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("Path is empty".to_string());
    }
    let p = Path::new(trimmed);
    if !p.exists() {
        return Err(format!("Path does not exist: {trimmed}"));
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let clean = trimmed
            .strip_prefix("\\\\?\\")
            .unwrap_or(trimmed)
            .replace('/', "\\");
        std::process::Command::new("explorer.exe")
            .raw_arg(format!("/select,\"{clean}\""))
            .spawn()
            .map_err(|e| e.to_string())?;
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .args(["-R", trimmed])
            .spawn()
            .map_err(|e| e.to_string())?;
        return Ok(());
    }

    #[cfg(target_os = "linux")]
    {
        let target = p.parent().unwrap_or(p);
        std::process::Command::new("xdg-open")
            .arg(target)
            .spawn()
            .map_err(|e| e.to_string())?;
        return Ok(());
    }

    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
    Err("Unsupported platform".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clean_server_path_handles_quotes_slashes_and_args() {
        let passthrough = |s: &str| s.to_string();
        assert_eq!(
            clean_server_path_with_expander(
                r#"  "C:\Program Files\App\thumb.dll" /Embedding  "#,
                passthrough
            ),
            r"C:\Program Files\App\thumb.dll"
        );
        assert_eq!(
            clean_server_path_with_expander(
                "D:\\Creo12.4/Creo 12.4.0.0/Common Files/applications/thumbnail_viewer/thumbplug.dll",
                passthrough
            ),
            r"D:\Creo12.4\Creo 12.4.0.0\Common Files\applications\thumbnail_viewer\thumbplug.dll"
        );
        assert_eq!(
            clean_server_path_with_expander(
                r"C:\Program Files\App\viewer.exe -thumb %1",
                passthrough
            ),
            r"C:\Program Files\App\viewer.exe"
        );
        assert_eq!(
            clean_server_path_with_expander(
                r"%ProgramFiles%\F3D\bin\F3DShellExtension.dll",
                |s| s.replace("%ProgramFiles%", r"C:\Program Files")
            ),
            r"C:\Program Files\F3D\bin\F3DShellExtension.dll"
        );
    }

    #[test]
    fn derive_program_name_prefers_meaningful_product_or_folder() {
        assert_eq!(
            derive_program_name(
                None,
                None,
                Some(r"D:\Program Files\F3D\bin\F3DShellExtension.dll"),
                Some("F3DShellExtension.F3DThumbnailProvider Class"),
                "{F3D0F3D0-7D37-4CCC-8999-4FDDDEBC5BE6}"
            ),
            "F3D"
        );
        assert_eq!(
            derive_program_name(
                None,
                None,
                Some(r"C:\Program Files\Blender Foundation\Blender 4.4\BlendThumb.dll"),
                Some("Blender Thumbnail Handler"),
                "{D45F043D-F17F-4e8a-8435-70971D9FA46D}"
            ),
            "Blender 4.4"
        );
        assert_eq!(
            derive_program_name(
                Some("PowerToys"),
                Some("PowerToys File Explorer Add-Ons Dll Exporter"),
                Some(r"C:\Users\Wonvy\AppData\Local\PowerToys\PowerToys.FileExplorerDLLExporter.dll"),
                Some("StlThumbnailProvider"),
                "{77257004-6F25-4521-B602-50ECC6EC62A6}"
            ),
            "PowerToys"
        );
        assert_eq!(
            derive_program_name(
                Some("RhinoHandlers.dll"),
                Some("Rhinoceros® Shell Extension"),
                Some(r"D:\Program Files\Rhino 7\System\RhinoHandlers.dll"),
                Some("Thumbnail Handler Class"),
                "{224C4242-E079-426E-8B17-016D513DBC89}"
            ),
            "Rhinoceros® Shell Extension"
        );
        assert_eq!(
            derive_program_name(
                Some("SOLIDWORKS 2025"),
                Some("sldthumbnailprovider"),
                Some(r"C:\Program Files\Common Files\SOLIDWORKS Shared\sldthumbnailprovider.dll"),
                None,
                "{72670837-AA64-4C1D-AB58-A9D9D31A1216}"
            ),
            "SOLIDWORKS 2025"
        );
        assert_eq!(
            derive_program_name(
                Some("AutoCAD"),
                Some("AutoCAD component"),
                Some(r"C:\Program Files\Common Files\Autodesk Shared\Thumbnail\AcThumbnail16.dll"),
                None,
                "{AC1DB655-4F9A-4C39-8AD2-A65324A4C446}"
            ),
            "AutoCAD"
        );
        assert_eq!(
            derive_program_name(
                Some("ThumbsUp"),
                Some("SketchUp Thumbnail Shell Extension"),
                Some(r"D:\Program Files\SketchUp\SketchUp 2026\SketchUp\ThumbsUp.dll"),
                None,
                "{D2C64DE6-305A-4961-A385-E6328DB6D669}"
            ),
            "SketchUp Thumbnail Shell Extension"
        );
        assert_eq!(
            derive_program_name(
                Some("NX"),
                Some("Siemens Industry Software Inc. Component"),
                Some(r"D:\Program Files\Siemens\NX2312\NXBIN\ugshext.dll"),
                None,
                "{7F546518-9AA7-4DE0-99CB-34F7746524D1}"
            ),
            "NX"
        );
        assert_eq!(
            derive_program_name(
                Some("Creo"),
                Some("Creo 12.4.0.0 from PTC"),
                Some(r"D:\Creo12.4\Creo 12.4.0.0\Common Files\applications\thumbnail_viewer\thumbplug.dll"),
                None,
                "{82F36750-C48F-49B5-83B2-723E828554AC}"
            ),
            "Creo"
        );
        assert_eq!(
            derive_program_name(
                None,
                None,
                None,
                Some("Missing Provider"),
                "{00000000-0000-0000-0000-000000000000}"
            ),
            "Missing Provider"
        );
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_inspect_thumbnails_returns_catalog() {
        let res = inspect_thumbnails_sync();
        assert_eq!(res.platform, "windows");
        assert_eq!(res.entries.len(), FORMAT_SPECS.len());
    }
}
