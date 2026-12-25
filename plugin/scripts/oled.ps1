# Writes an image straight to the OLED of a SteelSeries Apex Pro over USB HID.
# Uses only DLLs that ship with Windows.
#
# -Image  Base64 of 640 bytes: 128 x 40 pixels, row by row, highest bit on the left.
#         Without -Image, only the keyboard found is reported.
param([string]$Image)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using Microsoft.Win32.SafeHandles;

public class OledDevice
{
    public string Path;
    public int ProductId;
    public int ReportLength;
}

public static class Oled
{
    const int ImageLength = 128 * 40 / 8;
    const ushort VendorUsagePage = 0xFFC0;
    const byte ShowImageCommand = 0x61;

    [StructLayout(LayoutKind.Sequential)]
    struct InterfaceData { public int Size; public Guid Class; public int Flags; public IntPtr Reserved; }

    // HIDP_CAPS: 5 fields, 17 reserved, 10 counters, all 16 bits wide.
    [StructLayout(LayoutKind.Sequential)]
    struct Caps
    {
        public ushort Usage, UsagePage, InputLength, OutputLength, FeatureLength;
        [MarshalAs(UnmanagedType.ByValArray, SizeConst = 27)] public ushort[] Rest;
    }

    [DllImport("hid.dll")] static extern void HidD_GetHidGuid(out Guid guid);
    [DllImport("hid.dll", SetLastError = true)] static extern bool HidD_GetPreparsedData(SafeFileHandle device, out IntPtr data);
    [DllImport("hid.dll")] static extern bool HidD_FreePreparsedData(IntPtr data);
    [DllImport("hid.dll")] static extern int HidP_GetCaps(IntPtr data, out Caps caps);
    [DllImport("hid.dll", SetLastError = true)] static extern bool HidD_SetFeature(SafeFileHandle device, byte[] report, int length);
    [DllImport("setupapi.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr SetupDiGetClassDevsW(ref Guid guid, IntPtr enumerator, IntPtr parent, int flags);
    [DllImport("setupapi.dll", SetLastError = true)]
    static extern bool SetupDiEnumDeviceInterfaces(IntPtr set, IntPtr info, ref Guid guid, int index, ref InterfaceData data);
    [DllImport("setupapi.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool SetupDiGetDeviceInterfaceDetailW(IntPtr set, ref InterfaceData data, IntPtr detail, int size, out int needed, IntPtr info);
    [DllImport("setupapi.dll")] static extern bool SetupDiDestroyDeviceInfoList(IntPtr set);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern SafeFileHandle CreateFileW(string path, uint access, uint share, IntPtr security, uint mode, uint flags, IntPtr template);

    static List<string> HidPaths()
    {
        const int Present = 0x02, DeviceInterface = 0x10;
        var paths = new List<string>();
        Guid guid;
        HidD_GetHidGuid(out guid);
        IntPtr set = SetupDiGetClassDevsW(ref guid, IntPtr.Zero, IntPtr.Zero, Present | DeviceInterface);
        if (set == new IntPtr(-1)) throw new Win32Exception();
        try
        {
            var data = new InterfaceData { Size = Marshal.SizeOf(typeof(InterfaceData)) };
            for (int i = 0; SetupDiEnumDeviceInterfaces(set, IntPtr.Zero, ref guid, i, ref data); i++)
            {
                int size;
                SetupDiGetDeviceInterfaceDetailW(set, ref data, IntPtr.Zero, 0, out size, IntPtr.Zero);
                IntPtr detail = Marshal.AllocHGlobal(size);
                try
                {
                    Marshal.WriteInt32(detail, IntPtr.Size == 8 ? 8 : 6);
                    if (SetupDiGetDeviceInterfaceDetailW(set, ref data, detail, size, out size, IntPtr.Zero))
                        paths.Add(Marshal.PtrToStringUni(new IntPtr(detail.ToInt64() + 4)));
                }
                finally { Marshal.FreeHGlobal(detail); }
            }
        }
        finally { SetupDiDestroyDeviceInfoList(set); }
        return paths;
    }

    static SafeFileHandle Open(string path, uint access)
    {
        const uint ShareReadWrite = 3, OpenExisting = 3;
        return CreateFileW(path, access, ShareReadWrite, IntPtr.Zero, OpenExisting, 0, IntPtr.Zero);
    }

    /// Finds the vendor interface whose feature report can hold a whole image.
    public static OledDevice Find()
    {
        foreach (string path in HidPaths())
        {
            Match match = Regex.Match(path, "vid_1038&pid_([0-9a-f]{4})", RegexOptions.IgnoreCase);
            if (!match.Success) continue;
            using (SafeFileHandle handle = Open(path, 0))
            {
                IntPtr data;
                if (handle.IsInvalid || !HidD_GetPreparsedData(handle, out data)) continue;
                Caps caps;
                HidP_GetCaps(data, out caps);
                HidD_FreePreparsedData(data);
                if (caps.UsagePage != VendorUsagePage || caps.FeatureLength < ImageLength + 2) continue;
                return new OledDevice
                {
                    Path = path,
                    ProductId = Convert.ToInt32(match.Groups[1].Value, 16),
                    ReportLength = caps.FeatureLength,
                };
            }
        }
        return null;
    }

    public static void Show(OledDevice device, byte[] image)
    {
        if (image.Length != ImageLength) throw new ArgumentException("The image must be " + ImageLength + " bytes long.");
        // Byte 0 is report ID 0. Windows requires exactly the reported length.
        var report = new byte[device.ReportLength];
        report[1] = ShowImageCommand;
        image.CopyTo(report, 2);

        const uint ReadWrite = 0xC0000000;
        using (SafeFileHandle handle = Open(device.Path, ReadWrite))
        {
            if (handle.IsInvalid || !HidD_SetFeature(handle, report, report.Length)) throw new Win32Exception();
        }
    }
}
'@

# Some other models expect different commands, so nothing is sent to them.
$apexPro = 0x1610

try {
    $device = [Oled]::Find()
    if (-not $device) { throw 'No SteelSeries keyboard with an OLED found.' }

    $id = '1038:{0:x4}' -f $device.ProductId
    if ($device.ProductId -ne $apexPro) { throw "Keyboard $id is not supported, only the Apex Pro (1038:1610)." }

    if ($Image) { [Oled]::Show($device, [Convert]::FromBase64String($Image)) }
    "Apex Pro ($id)"
} catch {
    [Console]::Error.WriteLine($_.Exception.GetBaseException().Message)
    exit 1
}
