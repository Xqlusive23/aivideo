#pragma once
#include <windows.h>
#include <stdint.h>
#include <cstring>
#include "FrameProtocol.h"

class FrameMailbox {
public:
    FrameMailbox() {}
    ~FrameMailbox() { Close(); }

    bool Open() {
        if (_view) return true;
        const wchar_t* names[] = { ITVCAM_MAPPING_NAME, L"Global\\InspireTechVCamFrame" };
        for (auto n : names) {
            _map = OpenFileMappingW(FILE_MAP_READ, FALSE, n);
            if (_map) break;
        }
        if (!_map) return false;
        _view = (uint8_t*)MapViewOfFile(_map, FILE_MAP_READ, 0, 0, ITVCAM_MAPPING_SIZE);
        if (!_view) { CloseHandle(_map); _map = nullptr; return false; }
        _mutex = OpenMutexW(SYNCHRONIZE, FALSE, ITVCAM_MUTEX_NAME);
        if (!_mutex) _mutex = OpenMutexW(SYNCHRONIZE, FALSE, L"Global\\InspireTechVCamFrameMutex");
        _event = OpenEventW(SYNCHRONIZE, FALSE, ITVCAM_EVENT_NAME);
        if (!_event) _event = OpenEventW(SYNCHRONIZE, FALSE, L"Global\\InspireTechVCamFrameEvent");
        return true;
    }

    void Close() {
        if (_view) { UnmapViewOfFile(_view); _view = nullptr; }
        if (_map) { CloseHandle(_map); _map = nullptr; }
        if (_mutex) { CloseHandle(_mutex); _mutex = nullptr; }
        if (_event) { CloseHandle(_event); _event = nullptr; }
        _lastSeq = 0;
    }

    // copies latest RGBA frame into dst (must fit width*height*4). Returns true if a frame was copied.
    bool CopyLatest(uint32_t& w, uint32_t& h, uint64_t& seq, uint8_t* dst, uint32_t dstBytes) {
        if (!_view && !Open()) return false;
        if (_mutex) WaitForSingleObject(_mutex, 50);
        auto hdr = reinterpret_cast<const ITVCamHeader*>(_view);
        bool ok = false;
        if (hdr->magic == ITVCAM_MAGIC && hdr->version == ITVCAM_VERSION &&
            hdr->width > 0 && hdr->height > 0 && hdr->width <= ITVCAM_MAX_W && hdr->height <= ITVCAM_MAX_H) {
            uint32_t bytes = hdr->frameBytes;
            if (bytes <= ITVCAM_MAX_FRAME_BYTES && bytes <= dstBytes && hdr->seq != _lastSeq) {
                memcpy(dst, _view + sizeof(ITVCamHeader), bytes);
                w = hdr->width; h = hdr->height; seq = hdr->seq;
                _lastSeq = seq;
                ok = true;
            } else if (hdr->seq == _lastSeq && _lastSeq != 0) {
                // no new frame but we have one
                w = hdr->width; h = hdr->height; seq = hdr->seq;
            }
        }
        if (_mutex) ReleaseMutex(_mutex);
        return ok;
    }

    bool HasFrame() const { return _lastSeq != 0; }
    uint64_t LastSeq() const { return _lastSeq; }

private:
    HANDLE _map = nullptr;
    HANDLE _mutex = nullptr;
    HANDLE _event = nullptr;
    uint8_t* _view = nullptr;
    uint64_t _lastSeq = 0;
};
