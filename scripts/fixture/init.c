// PID 1 in the diskless guest. The only external device used is serial port 0.
#define _GNU_SOURCE
#include <fcntl.h>
#include <grp.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/mount.h>
#include <sys/prctl.h>
#include <sys/reboot.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <sys/sysmacros.h>
#include <sys/wait.h>
#include <termios.h>
#include <unistd.h>

static void require(int ok) {
    if (!ok) {
        perror("guest setup");
        reboot(RB_AUTOBOOT);
        _exit(1);
    }
}
int main(void) {
    if (getpid() != 1) return 1;
    require(!mount("proc", "/proc", "proc", MS_NOSUID|MS_NODEV|MS_NOEXEC, NULL));
    require(!mount("sysfs", "/sys", "sysfs", MS_NOSUID|MS_NODEV|MS_NOEXEC|MS_RDONLY, NULL));
    require(!mount("tmpfs", "/tmp", "tmpfs", MS_NOSUID|MS_NODEV|MS_NOEXEC,
                   "mode=1777,size=33554432,nr_inodes=128"));
    require(!mknod("/dev/ttyS0", S_IFCHR|0600, makedev(4, 64)));
    require(!mknod("/dev/null", S_IFCHR|0666, makedev(1, 3)));
    require(!mknod("/dev/urandom", S_IFCHR|0444, makedev(1, 9)));
    int fd = open("/dev/ttyS0", O_RDWR|O_NOCTTY);
    struct termios tty;
    require(fd>=0 && !tcgetattr(fd, &tty));
    cfmakeraw(&tty);
    cfsetspeed(&tty, B115200);
    require(!tcsetattr(fd, TCSANOW, &tty));
    for(int i=0;i<3;i++) require(dup2(fd,i)>=0);
    if(fd>2)close(fd);
    pid_t child=fork();
    require(child>=0);
    if(!child){
        struct rlimit files={32,32}, tasks={24,24}, core={0,0};
        require(!setrlimit(RLIMIT_NOFILE,&files) && !setrlimit(RLIMIT_NPROC,&tasks)
                && !setrlimit(RLIMIT_CORE,&core));
        require(!setgroups(0,NULL) && !setgid(65534) && !setuid(65534));
        require(!prctl(PR_SET_NO_NEW_PRIVS,1,0,0,0));
        char *const env[]={NULL};
        char *const args[]={"/node","--experimental-vm-modules","--no-warnings","--max-old-space-size=96","/guest.mjs",NULL};
        execve(args[0],args,env);
        _exit(1);
    }
    int status;
    waitpid(child,&status,0);
    tcdrain(1);
    reboot(RB_AUTOBOOT);
    return 1;
}
