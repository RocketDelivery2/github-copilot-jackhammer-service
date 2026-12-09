using System;
using System.IO;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Security.Cryptography;
using System.Text;
using System.Collections.Generic;
// Read-only ACL and SID check; fixture decryption is domain-separated by entropy.
// Live decryption has a separate hard seal. No account or ACL creation is performed here.
internal static class IdentityVault {
 static readonly string SystemSid="S-1-5-18", AdminSid="S-1-5-32-544";
 static readonly byte[] FixtureEntropy=Encoding.UTF8.GetBytes("Jackhammer.Stage2.v060.fixture-only");
 static readonly byte[] LiveEntropy=Encoding.UTF8.GetBytes("Jackhammer.Stage2.production.v1");
 static string CurrentSid(){using(var w=WindowsIdentity.GetCurrent()){if(w.User==null)throw new Exception();return w.User.Value;}}
 static HashSet<string> SidSet(string csv){var s=new HashSet<string>(StringComparer.Ordinal);if(csv.Length>0)foreach(string item in csv.Split(',')){var sid=new SecurityIdentifier(item);if(sid.Value!=item||!s.Add(item))throw new Exception();}return s;}
 static string CheckPath(string p){if(!Path.IsPathRooted(p)||p.Length<3||p[1]!=':'||p[2]!='\\'||p.IndexOf(':',2)>=0||!String.Equals(Path.GetFullPath(p),p,StringComparison.OrdinalIgnoreCase))throw new Exception();var drive=new DriveInfo(Path.GetPathRoot(p));if(drive.DriveType!=DriveType.Fixed||!String.Equals(drive.DriveFormat,"NTFS",StringComparison.OrdinalIgnoreCase))throw new Exception();string root=Path.GetPathRoot(p), current=root;foreach(string part in p.Substring(root.Length).Split('\\')){if(part.Length==0||part=="."||part==".."||part.EndsWith(".")||part.EndsWith(" "))throw new Exception();current=Path.Combine(current,part);if((File.GetAttributes(current)&FileAttributes.ReparsePoint)!=0)throw new Exception();}return p;}
 static void Check(string expected,string p,string writersCsv,string readersCsv){if(CurrentSid()!=expected)throw new Exception();p=CheckPath(p);var writers=SidSet(writersCsv);var readers=SidSet(readersCsv);writers.Add(SystemSid);writers.Add(AdminSid);if(!writers.Contains(expected)&&!readers.Contains(expected))throw new Exception();FileSystemSecurity sec=(File.GetAttributes(p)&FileAttributes.Directory)!=0?(FileSystemSecurity)Directory.GetAccessControl(p):File.GetAccessControl(p);if(!sec.AreAccessRulesCanonical)throw new Exception();var owner=(SecurityIdentifier)sec.GetOwner(typeof(SecurityIdentifier));if(owner==null||!writers.Contains(owner.Value))throw new Exception();bool any=false;foreach(FileSystemAccessRule rule in sec.GetAccessRules(true,true,typeof(SecurityIdentifier))){string id=rule.IdentityReference.Value;if(rule.AccessControlType!=AccessControlType.Allow)throw new Exception();if(!writers.Contains(id)){if(!readers.Contains(id)||(rule.FileSystemRights&~(FileSystemRights.ReadAndExecute|FileSystemRights.Synchronize))!=0)throw new Exception();}if(id==expected)any=true;}if(!any)throw new Exception();}
 static int Main(string[] a){try{if(a.Length==1&&a[0]=="sid"){Console.Write(CurrentSid());return 0;}if(a.Length==5&&a[0]=="check"){Check(a[1],a[2],a[3],a[4]);Console.Write("OK");return 0;}if(a.Length==3&&(a[0]=="decrypt-fixture"||a[0]=="decrypt-live")){if(a[0]=="decrypt-live")return 125; // sealed build: do not decrypt real keys
 Check(a[1],a[2],a[1],"");var info=new FileInfo(a[2]);if(info.Length<1||info.Length>16384)throw new Exception();byte[] enc=File.ReadAllBytes(a[2]),clear=null;try{clear=ProtectedData.Unprotect(enc,a[0]=="decrypt-fixture"?FixtureEntropy:LiveEntropy,DataProtectionScope.CurrentUser);if(clear.Length<1||clear.Length>4096)throw new Exception();if(a[0]=="decrypt-fixture"&&Encoding.UTF8.GetString(clear)!="JH_V060_SYNTHETIC_CANARY")throw new Exception();using(var output=Console.OpenStandardOutput()){output.Write(clear,0,clear.Length);output.Flush();}return 0;}finally{Array.Clear(enc,0,enc.Length);if(clear!=null)Array.Clear(clear,0,clear.Length);}}return 125;}catch{return 125;}}
}
