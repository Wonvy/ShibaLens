// ============================================================================
// Shiba Hero Animated GIF Player (32-bit x86 Win32 DLL for NSIS installers)
//
// Zero CRT / zero external dependencies beyond Windows built-in:
//   kernel32.dll, user32.dll, gdi32.dll, ole32.dll, gdiplus.dll
//
// Architecture:
//   - Loads GIF fully into an HGLOBAL IStream (no persistent file lock).
//   - Decodes frame 0 synchronously before returning so the first paint has
//     zero blank flash.
//   - Runs a lightweight background thread to decode & scale subsequent frames
//     into a back-buffer 32-bit DIBSection, swaps into the front-buffer under
//     a CRITICAL_SECTION, and calls InvalidateRect(..., FALSE).
//   - UI thread WM_PAINT performs a single atomic BitBlt; WM_ERASEBKGND
//     returns 1 for completely flicker-free 25 FPS animation across all pages.
//   - Automatically stops and cleans up on WM_DESTROY or ShibaHeroGifStop().
// ============================================================================

#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <objidl.h>
#include <gdiplus.h>

using namespace Gdiplus;
using namespace Gdiplus::DllExports;

static const WCHAR* kBannerClassName = L"ShibaHeroGifBannerClass";

// FrameDimensionTime GUID: {6AEDBD6D-3FB5-418A-83A6-7F45229DC872}
static const GUID kFrameDimTime = {
    0x6aedbd6d, 0x3fb5, 0x418a,
    { 0x83, 0xa6, 0x7f, 0x45, 0x22, 0x9d, 0xc8, 0x72 }
};

struct HeroState {
    HINSTANCE hInst;
    HWND hwnd;
    int dstW;
    int dstH;
    UINT srcW;
    UINT srcH;

    ULONG_PTR gdipToken;
    IStream* stream;
    GpImage* image;
    GpImageAttributes* imgAttr;

    UINT frameCount;
    UINT currentFrame;
    UINT* frameDelaysMs;

    HDC hdcFront;
    HBITMAP hbmFront;
    HGDIOBJ hOldFront;

    HDC hdcBack;
    HBITMAP hbmBack;
    HGDIOBJ hOldBack;
    GpGraphics* backGraphics;

    CRITICAL_SECTION cs;
    BOOL csInit;
    HANDLE hStopEvent;
    HANDLE hThread;
    BOOL cleaned;
};

static HINSTANCE g_hInst = NULL;
static HeroState* g_state = NULL;

static void ZeroBytes(void* p, SIZE_T cb) {
    volatile BYTE* b = (volatile BYTE*)p;
    for (SIZE_T i = 0; i < cb; ++i) b[i] = 0;
}

static void* AllocZero(SIZE_T cb) {
    return HeapAlloc(GetProcessHeap(), HEAP_ZERO_MEMORY, cb);
}

static void FreeMem(void* p) {
    if (p) HeapFree(GetProcessHeap(), 0, p);
}

static BOOL CreateDibSurface(int w, int h, HDC* outDc, HBITMAP* outBm, HGDIOBJ* outOld) {
    BITMAPINFO bmi;
    ZeroBytes(&bmi, sizeof(bmi));
    bmi.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
    bmi.bmiHeader.biWidth = w;
    bmi.bmiHeader.biHeight = -h; // top-down DIB
    bmi.bmiHeader.biPlanes = 1;
    bmi.bmiHeader.biBitCount = 32;
    bmi.bmiHeader.biCompression = BI_RGB;

    HDC hdc = CreateCompatibleDC(NULL);
    if (!hdc) return FALSE;

    void* bits = NULL;
    HBITMAP hbm = CreateDIBSection(hdc, &bmi, DIB_RGB_COLORS, &bits, NULL, 0);
    if (!hbm) {
        DeleteDC(hdc);
        return FALSE;
    }

    HGDIOBJ old = SelectObject(hdc, hbm);
    *outDc = hdc;
    *outBm = hbm;
    *outOld = old;
    return TRUE;
}

static BOOL RenderFrame(HeroState* st, UINT frameIndex) {
    if (!st || !st->image || !st->backGraphics) return FALSE;

    if (st->frameCount > 1) {
        GdipImageSelectActiveFrame(st->image, &kFrameDimTime, frameIndex);
    }

    // Draw into back buffer (exact 1:1 or HighQualityBicubic with TileFlipXY edge wrap)
    GpStatus status = GdipDrawImageRectRectI(
        st->backGraphics,
        st->image,
        0, 0, st->dstW, st->dstH,
        0, 0, (INT)st->srcW, (INT)st->srcH,
        UnitPixel,
        st->imgAttr,
        NULL,
        NULL);
    if (status != Ok) return FALSE;

    EnterCriticalSection(&st->cs);
    BitBlt(st->hdcFront, 0, 0, st->dstW, st->dstH, st->hdcBack, 0, 0, SRCCOPY);
    LeaveCriticalSection(&st->cs);
    return TRUE;
}

static DWORD WINAPI AnimThreadProc(LPVOID param) {
    HeroState* st = (HeroState*)param;
    if (!st || st->frameCount <= 1) return 0;

    UINT idx = st->currentFrame;
    DWORD prevRenderMs = 0;
    for (;;) {
        UINT delay = st->frameDelaysMs ? st->frameDelaysMs[idx] : 40;
        if (delay < 20) delay = 40;
        DWORD waitMs = (delay > prevRenderMs) ? (delay - prevRenderMs) : 1;

        if (WaitForSingleObject(st->hStopEvent, waitMs) != WAIT_TIMEOUT) {
            break;
        }

        idx = (idx + 1) % st->frameCount;
        DWORD t0 = GetTickCount();
        if (RenderFrame(st, idx)) {
            st->currentFrame = idx;
            HWND h = st->hwnd;
            if (h && IsWindow(h)) {
                InvalidateRect(h, NULL, FALSE);
            }
        }
        prevRenderMs = GetTickCount() - t0;
    }
    return 0;
}

static void CleanupState(HeroState* st) {
    if (!st || st->cleaned) return;
    st->cleaned = TRUE;

    if (st->hStopEvent) {
        SetEvent(st->hStopEvent);
    }
    if (st->hThread) {
        WaitForSingleObject(st->hThread, 2000);
        CloseHandle(st->hThread);
        st->hThread = NULL;
    }
    if (st->hStopEvent) {
        CloseHandle(st->hStopEvent);
        st->hStopEvent = NULL;
    }

    if (st->backGraphics) {
        GdipDeleteGraphics(st->backGraphics);
        st->backGraphics = NULL;
    }
    if (st->imgAttr) {
        GdipDisposeImageAttributes(st->imgAttr);
        st->imgAttr = NULL;
    }
    if (st->image) {
        GdipDisposeImage(st->image);
        st->image = NULL;
    }
    if (st->stream) {
        st->stream->Release();
        st->stream = NULL;
    }
    if (st->frameDelaysMs) {
        FreeMem(st->frameDelaysMs);
        st->frameDelaysMs = NULL;
    }

    if (st->hdcBack) {
        if (st->hOldBack) SelectObject(st->hdcBack, st->hOldBack);
        if (st->hbmBack) DeleteObject(st->hbmBack);
        DeleteDC(st->hdcBack);
        st->hdcBack = NULL;
        st->hbmBack = NULL;
        st->hOldBack = NULL;
    }
    if (st->hdcFront) {
        if (st->hOldFront) SelectObject(st->hdcFront, st->hOldFront);
        if (st->hbmFront) DeleteObject(st->hbmFront);
        DeleteDC(st->hdcFront);
        st->hdcFront = NULL;
        st->hbmFront = NULL;
        st->hOldFront = NULL;
    }

    if (st->gdipToken) {
        GdiplusShutdown(st->gdipToken);
        st->gdipToken = 0;
    }
    if (st->csInit) {
        DeleteCriticalSection(&st->cs);
        st->csInit = FALSE;
    }
}

static LRESULT CALLBACK BannerWndProc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam) {
    HeroState* st = (HeroState*)GetWindowLongPtrW(hwnd, GWLP_USERDATA);

    switch (msg) {
    case WM_ERASEBKGND:
        return 1;

    case WM_PAINT: {
        PAINTSTRUCT ps;
        HDC hdc = BeginPaint(hwnd, &ps);
        if (st && !st->cleaned && st->hdcFront) {
            EnterCriticalSection(&st->cs);
            BitBlt(
                hdc,
                ps.rcPaint.left, ps.rcPaint.top,
                ps.rcPaint.right - ps.rcPaint.left,
                ps.rcPaint.bottom - ps.rcPaint.top,
                st->hdcFront,
                ps.rcPaint.left, ps.rcPaint.top,
                SRCCOPY);
            LeaveCriticalSection(&st->cs);
        }
        EndPaint(hwnd, &ps);
        return 0;
    }

    case WM_PRINTCLIENT: {
        HDC hdc = (HDC)wParam;
        if (hdc && st && !st->cleaned && st->hdcFront) {
            EnterCriticalSection(&st->cs);
            BitBlt(hdc, 0, 0, st->dstW, st->dstH, st->hdcFront, 0, 0, SRCCOPY);
            LeaveCriticalSection(&st->cs);
        }
        return 0;
    }

    case WM_DESTROY:
        if (st) {
            st->hwnd = NULL;
            SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
            CleanupState(st);
            if (g_state == st) g_state = NULL;
            FreeMem(st);
        }
        return 0;
    }

    return DefWindowProcW(hwnd, msg, wParam, lParam);
}

static IStream* LoadFileToMemStream(const WCHAR* filePath) {
    HANDLE hFile = CreateFileW(
        filePath, GENERIC_READ, FILE_SHARE_READ, NULL,
        OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
    if (hFile == INVALID_HANDLE_VALUE) return NULL;

    LARGE_INTEGER liSize;
    if (!GetFileSizeEx(hFile, &liSize) || liSize.QuadPart <= 0 || liSize.QuadPart > 64 * 1024 * 1024) {
        CloseHandle(hFile);
        return NULL;
    }

    DWORD size = (DWORD)liSize.QuadPart;
    HGLOBAL hMem = GlobalAlloc(GMEM_MOVEABLE, size);
    if (!hMem) {
        CloseHandle(hFile);
        return NULL;
    }

    void* ptr = GlobalLock(hMem);
    if (!ptr) {
        GlobalFree(hMem);
        CloseHandle(hFile);
        return NULL;
    }

    DWORD totalRead = 0;
    while (totalRead < size) {
        DWORD chunk = 0;
        if (!ReadFile(hFile, (BYTE*)ptr + totalRead, size - totalRead, &chunk, NULL) || chunk == 0) {
            break;
        }
        totalRead += chunk;
    }
    GlobalUnlock(hMem);
    CloseHandle(hFile);

    if (totalRead != size) {
        GlobalFree(hMem);
        return NULL;
    }

    IStream* stream = NULL;
    if (FAILED(CreateStreamOnHGlobal(hMem, TRUE, &stream)) || !stream) {
        GlobalFree(hMem);
        return NULL;
    }
    return stream;
}

extern "C" int __stdcall ShibaHeroGifStop(void) {
    if (g_state) {
        HWND h = g_state->hwnd;
        if (h && IsWindow(h)) {
            DestroyWindow(h);
        } else {
            HeroState* st = g_state;
            g_state = NULL;
            CleanupState(st);
            FreeMem(st);
        }
    }
    if (g_hInst) {
        UnregisterClassW(kBannerClassName, g_hInst);
    }
    return 1;
}

extern "C" int __stdcall ShibaHeroGifStart(
    HWND hwndParent,
    int x,
    int y,
    int width,
    int height,
    const WCHAR* gifPath)
{
    if (!hwndParent || !IsWindow(hwndParent) || width <= 0 || height <= 0 || !gifPath || !gifPath[0]) {
        return 0;
    }

    // Stop any previous instance cleanly
    if (g_state) {
        ShibaHeroGifStop();
    }

    HeroState* st = (HeroState*)AllocZero(sizeof(HeroState));
    if (!st) return 0;

    st->hInst = g_hInst;
    st->dstW = width;
    st->dstH = height;
    InitializeCriticalSection(&st->cs);
    st->csInit = TRUE;

    GdiplusStartupInput gsi;
    ZeroBytes(&gsi, sizeof(gsi));
    gsi.GdiplusVersion = 1;
    if (GdiplusStartup(&st->gdipToken, &gsi, NULL) != Ok) {
        CleanupState(st);
        FreeMem(st);
        return 0;
    }

    st->stream = LoadFileToMemStream(gifPath);
    if (!st->stream) {
        CleanupState(st);
        FreeMem(st);
        return 0;
    }

    if (GdipLoadImageFromStream(st->stream, &st->image) != Ok || !st->image) {
        CleanupState(st);
        FreeMem(st);
        return 0;
    }

    GdipGetImageWidth(st->image, &st->srcW);
    GdipGetImageHeight(st->image, &st->srcH);
    if (st->srcW == 0 || st->srcH == 0) {
        CleanupState(st);
        FreeMem(st);
        return 0;
    }

    st->frameCount = 1;
    GdipImageGetFrameCount(st->image, &kFrameDimTime, &st->frameCount);
    if (st->frameCount == 0) st->frameCount = 1;

    // Read per-frame delays (PropertyTagFrameDelay = 0x5100, units of 10ms)
    st->frameDelaysMs = (UINT*)AllocZero(sizeof(UINT) * st->frameCount);
    if (st->frameDelaysMs) {
        for (UINT i = 0; i < st->frameCount; ++i) {
            st->frameDelaysMs[i] = 40;
        }
        UINT propSize = 0;
        if (GdipGetPropertyItemSize(st->image, PropertyTagFrameDelay, &propSize) == Ok && propSize >= sizeof(PropertyItem)) {
            PropertyItem* item = (PropertyItem*)AllocZero(propSize);
            if (item) {
                if (GdipGetPropertyItem(st->image, PropertyTagFrameDelay, propSize, item) == Ok && item->value) {
                    UINT n = item->length / sizeof(UINT32);
                    if (n > st->frameCount) n = st->frameCount;
                    const UINT32* raw = (const UINT32*)item->value;
                    for (UINT i = 0; i < n; ++i) {
                        UINT ms = raw[i] * 10;
                        st->frameDelaysMs[i] = (ms >= 20) ? ms : 40;
                    }
                }
                FreeMem(item);
            }
        }
    }

    if (!CreateDibSurface(width, height, &st->hdcFront, &st->hbmFront, &st->hOldFront) ||
        !CreateDibSurface(width, height, &st->hdcBack, &st->hbmBack, &st->hOldBack)) {
        CleanupState(st);
        FreeMem(st);
        return 0;
    }

    if (GdipCreateFromHDC(st->hdcBack, &st->backGraphics) != Ok || !st->backGraphics) {
        CleanupState(st);
        FreeMem(st);
        return 0;
    }

    GdipSetCompositingMode(st->backGraphics, CompositingModeSourceCopy);
    if ((int)st->srcW == width && (int)st->srcH == height) {
        GdipSetInterpolationMode(st->backGraphics, InterpolationModeNearestNeighbor);
    } else {
        GdipSetInterpolationMode(st->backGraphics, InterpolationModeHighQualityBicubic);
        GdipSetPixelOffsetMode(st->backGraphics, PixelOffsetModeHalf);
    }

    if (GdipCreateImageAttributes(&st->imgAttr) == Ok && st->imgAttr) {
        GdipSetImageAttributesWrapMode(st->imgAttr, WrapModeTileFlipXY, 0, FALSE);
    }

    // Synchronously render Frame 0 into front buffer before creating window
    if (!RenderFrame(st, 0)) {
        CleanupState(st);
        FreeMem(st);
        return 0;
    }

    WNDCLASSEXW wc;
    ZeroBytes(&wc, sizeof(wc));
    wc.cbSize = sizeof(wc);
    wc.style = CS_HREDRAW | CS_VREDRAW;
    wc.lpfnWndProc = BannerWndProc;
    wc.hInstance = g_hInst;
    wc.hCursor = LoadCursorW(NULL, IDC_ARROW);
    wc.lpszClassName = kBannerClassName;
    RegisterClassExW(&wc);

    HWND hwnd = CreateWindowExW(
        WS_EX_NOPARENTNOTIFY,
        kBannerClassName,
        L"",
        WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
        x, y, width, height,
        hwndParent,
        (HMENU)(UINT_PTR)19001,
        g_hInst,
        NULL);
    if (!hwnd) {
        CleanupState(st);
        FreeMem(st);
        return 0;
    }

    st->hwnd = hwnd;
    SetWindowLongPtrW(hwnd, GWLP_USERDATA, (LONG_PTR)st);
    g_state = st;

    if (st->frameCount > 1) {
        st->hStopEvent = CreateEventW(NULL, TRUE, FALSE, NULL);
        if (st->hStopEvent) {
            st->hThread = CreateThread(NULL, 0, AnimThreadProc, st, 0, NULL);
        }
    }

    InvalidateRect(hwnd, NULL, FALSE);
    return (int)(UINT_PTR)hwnd;
}

BOOL WINAPI DllMain(HINSTANCE hinstDLL, DWORD fdwReason, LPVOID lpvReserved) {
    (void)lpvReserved;
    if (fdwReason == DLL_PROCESS_ATTACH) {
        g_hInst = hinstDLL;
        DisableThreadLibraryCalls(hinstDLL);
    }
    return TRUE;
}
