using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
// Fixed child supervisor. Parent must treat any abnormal helper exit as unknown.
internal static class JobRunner {
 [StructLayout(LayoutKind.Sequential)] struct Basic { public long PerProcess,PerJob; public uint Flags; public UIntPtr Min,Max; public uint Active; public UIntPtr Affinity; public uint Priority,Scheduling; }
 [StructLayout(LayoutKind.Sequential)] struct Io { public ulong A,B,C,D,E,F; }
 [StructLayout(LayoutKind.Sequential)] struct Extended { public Basic Basic; public Io Io; public UIntPtr ProcessMemory,JobMemory,PeakProcess,PeakJob; }
 [StructLayout(LayoutKind.Sequential)] struct Accounting { public long A,B,C,D; public uint PageFaults,Total,Active,Terminated; }
 [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)] struct Startup { public int cb; public string reserved,desktop,title; public uint x,y,xSize,ySize,xChars,yChars,fill,flags; public ushort show,cbReserved; public IntPtr reserved2,stdin,stdout,stderr; }
 [StructLayout(LayoutKind.Sequential)] struct Proc { public IntPtr process,thread; public uint pid,tid; }
 [DllImport("kernel32.dll",SetLastError=true,CharSet=CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr a,string name);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job,int kind,ref Extended data,uint size);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr job,int kind,out Accounting data,uint size,IntPtr len);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool TerminateJobObject(IntPtr job,uint code);
 [DllImport("kernel32.dll",SetLastError=true,CharSet=CharSet.Unicode)] static extern bool CreateProcess(string app,StringBuilder cmd,IntPtr pa,IntPtr ta,bool inherit,uint flags,IntPtr env,string cwd,ref Startup si,out Proc pi);
 [DllImport("kernel32.dll",SetLastError=true)] static extern uint ResumeThread(IntPtr thread);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool TerminateProcess(IntPtr process,uint code);
 [DllImport("kernel32.dll",SetLastError=true)] static extern uint WaitForSingleObject(IntPtr handle,uint ms);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetExitCodeProcess(IntPtr process,out uint code);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool CloseHandle(IntPtr handle);
 [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int n);
 [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool DuplicateHandle(IntPtr source,IntPtr handle,IntPtr target,out IntPtr dup,uint access,bool inherit,uint options);
 static IntPtr Dup(int n){IntPtr h; if(!DuplicateHandle(GetCurrentProcess(),GetStdHandle(n),GetCurrentProcess(),out h,0,true,2))throw new Exception();return h;}
 static string Quote(string s){var b=new StringBuilder("\"");int slash=0;foreach(char c in s){if(c=='\\'){slash++;continue;}if(c=='\"'){b.Append('\\',slash*2+1);b.Append(c);}else{b.Append('\\',slash);b.Append(c);}slash=0;}b.Append('\\',slash*2);b.Append('"');return b.ToString();}
 static bool Empty(IntPtr job){Accounting a;return QueryInformationJobObject(job,1,out a,(uint)Marshal.SizeOf(typeof(Accounting)),IntPtr.Zero)&&a.Active==0;}
 static bool Drain(IntPtr job){if(Empty(job))return true;if(!TerminateJobObject(job,124))return false;var w=Stopwatch.StartNew();while(w.ElapsedMilliseconds<1000){if(Empty(job))return true;Thread.Sleep(10);}return Empty(job);}
 static int Main(string[] args){int ms;if(args.Length<2||!int.TryParse(args[0],out ms)||ms<1||ms>7200000||!System.IO.Path.IsPathRooted(args[1]))return 125;IntPtr job=IntPtr.Zero;Proc p=new Proc();Startup s=new Startup();bool assigned=false;try{job=CreateJobObject(IntPtr.Zero,null);if(job==IntPtr.Zero)return 125;var x=new Extended();x.Basic.Flags=0x2000; // KILL_ON_JOB_CLOSE; no breakaway flags
 if(!SetInformationJobObject(job,9,ref x,(uint)Marshal.SizeOf(typeof(Extended))))return 125;
 s.cb=Marshal.SizeOf(typeof(Startup));s.flags=0x100;s.stdin=Dup(-10);s.stdout=Dup(-11);s.stderr=Dup(-12);var cmd=new StringBuilder();for(int i=1;i<args.Length;i++){if(i>1)cmd.Append(' ');cmd.Append(Quote(args[i]));}
 if(!CreateProcess(args[1],cmd,IntPtr.Zero,IntPtr.Zero,true,0x4|0x08000000,IntPtr.Zero,null,ref s,out p))return 125;
 if(!AssignProcessToJobObject(job,p.process)){TerminateProcess(p.process,125);WaitForSingleObject(p.process,1000);return 125;}assigned=true;
 if(ResumeThread(p.thread)==0xffffffff)return 125;uint wait=WaitForSingleObject(p.process,(uint)ms);if(wait!=0)return Drain(job)?124:125;
 uint code;if(!GetExitCodeProcess(p.process,out code))return 125;var grace=Stopwatch.StartNew();while(!Empty(job)&&grace.ElapsedMilliseconds<200)Thread.Sleep(10);if(!Empty(job))return Drain(job)?124:125;
 return code==0?0:code==124||code==125||code==126?126:unchecked((int)code);
 }catch{return 125;}finally{if(job!=IntPtr.Zero){if(assigned)Drain(job);CloseHandle(job);}if(p.process!=IntPtr.Zero)CloseHandle(p.process);if(p.thread!=IntPtr.Zero)CloseHandle(p.thread);foreach(IntPtr h in new[]{s.stdin,s.stdout,s.stderr})if(h!=IntPtr.Zero)CloseHandle(h);}}
}
