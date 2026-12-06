#pragma once
#include <stdint.h>

#define ITVCAM_MAPPING_NAME L"Local\\InspireTechVCamFrame"
#define ITVCAM_MUTEX_NAME   L"Local\\InspireTechVCamFrameMutex"
#define ITVCAM_EVENT_NAME   L"Local\\InspireTechVCamFrameEvent"
#define ITVCAM_MAGIC        0x49545643u /* ITVC */
#define ITVCAM_VERSION      1u
#define ITVCAM_MAX_W        1920u
#define ITVCAM_MAX_H        1920u
#define ITVCAM_MAX_FRAME_BYTES (ITVCAM_MAX_W * ITVCAM_MAX_H * 4u)

#pragma pack(push, 1)
struct ITVCamHeader {
    uint32_t magic;
    uint32_t version;
    uint32_t width;
    uint32_t height;
    uint32_t stride;      /* bytes per row */
    uint32_t frameBytes;  /* width*height*4 */
    uint64_t seq;         /* increments per frame */
    int64_t  timestamp100ns;
};
#pragma pack(pop)

#define ITVCAM_MAPPING_SIZE ((uint32_t)sizeof(ITVCamHeader) + ITVCAM_MAX_FRAME_BYTES)
