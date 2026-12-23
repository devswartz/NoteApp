using System.Runtime.InteropServices;
using FlaUI.Core.WindowsAPI;

namespace Notivelo.Windows.UiTests;

/// <summary>Real keys (SendInput) for the tests, in place of FlaUI's <c>Keyboard</c>, which sends the arrows, Home, End, Delete and so on without the
/// extended-key flag. Windows then takes them for the number pad's: with NumLock on (usual on a real PC, off on a hosted runner) it lets go of a held
/// Shift around each one, so the app got an unshifted arrow and Shift-selection never happened.</summary>
internal static class Keys
{
    [StructLayout(LayoutKind.Sequential)]
    private struct KeyInput { public ushort Vk, Scan; public uint Flags, Time; public IntPtr Extra; }

    // the INPUT union is as large as MOUSEINPUT: the two pads make this struct that size (40 bytes on x64)
    [StructLayout(LayoutKind.Sequential)]
    private struct Input { public uint Type; public KeyInput Ki; private readonly int _pad1, _pad2; }

    [DllImport("user32.dll", SetLastError = true)] private static extern uint SendInput(uint n, Input[] inputs, int size);
    [DllImport("user32.dll", EntryPoint = "MapVirtualKeyW")] private static extern uint MapVirtualKey(uint code, uint mapType);

    private const uint InputKeyboard = 1, Extended = 0x0001, Up = 0x0002;

    /// <summary>Press and let go of each key in turn.</summary>
    public static void Type(params VirtualKeyShort[] keys)
    {
        foreach (var k in keys) { Send(k, up: false); Send(k, up: true); }
    }

    /// <summary>Hold the keys down in the order given, then let go in the opposite order.</summary>
    public static void TypeSimultaneously(params VirtualKeyShort[] keys)
    {
        var held = 0;
        try { for (; held < keys.Length; held++) Send(keys[held], up: false); }
        finally { while (held > 0) Send(keys[--held], up: true); }   // never leave a key down on somebody's PC
    }

    private static void Send(VirtualKeyShort key, bool up)
    {
        var vk = (ushort)key;
        var input = new Input
        {
            Type = InputKeyboard,
            Ki = new KeyInput { Vk = vk, Scan = (ushort)MapVirtualKey(vk, 0), Flags = (RunRules.IsExtendedKey(vk) ? Extended : 0) | (up ? Up : 0) },
        };
        if (SendInput(1, new[] { input }, Marshal.SizeOf<Input>()) != 1)
            throw new InvalidOperationException($"Windows did not take the key (error {Marshal.GetLastWin32Error()}): is the desktop locked, or a program run as administrator in front?");
    }
}
