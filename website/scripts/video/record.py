# One real session: Sosie in one terminal, psql in another. Writes what each printed, step by step.
import os,pty,sys,time,select,json,signal,struct,fcntl,termios,re
home,cwd,dest=sys.argv[1:4]
env=dict(os.environ,TERM='dumb',SOSIE_HOME=home,PAGER='cat',PSQL_PAGER='cat',PSQLRC='/dev/null',PATH='/opt/node24/bin:'+os.environ['PATH'])
def start(argv):
    pid,fd=pty.fork()
    if pid==0:
        os.chdir(cwd);os.execvpe(argv[0],argv,env)
    fcntl.ioctl(fd,termios.TIOCSWINSZ,struct.pack('HHHH',50,110,0,0))
    return pid,fd
def until(fd,pat,limit=60):
    buf=b'';end=time.time()+limit
    while time.time()<end:
        if select.select([fd],[],[],0.2)[0]:
            try:buf+=os.read(fd,65536)
            except OSError:break
        if re.search(pat,buf):break
    time.sleep(.3)
    while select.select([fd],[],[],0.3)[0]:buf+=os.read(fd,65536)
    return re.sub(r'\x1b\[[0-9;?]*[A-Za-z]','',buf.decode()).replace('\r\n','\n')
# Once before the recording: it asks to download the sample's small Postgres, and keeps it. The video starts after that.
if not os.path.isdir(os.path.join(home,'sample')):
    pid,fd=start(['npx','--yes','@sosie/cli']);until(fd,rb'\(hidden\)');os.write(fd,b'\r');until(fd,rb'\(Y/n\)');os.write(fd,b'\r')
    until(fd,rb'postgres://localhost:\d+/shop[\s\S]*connection string');os.write(fd,b'\x03');time.sleep(5);os.close(fd)
steps=[]
sp,sf=start(['npx','--yes','@sosie/cli'])
a=until(sf,rb'\(hidden\)');os.write(sf,b'\r')
b=until(sf,rb'postgres://localhost:\d+/shop[\s\S]*connection string');
steps.append({'terminal':'sosie','typed':'npx @sosie/cli','output':a});steps.append({'terminal':'sosie','typed':'\n','output':b})
url=re.search(r'postgres://localhost:\d+/shop',b).group(0)
fake=re.search(r'What your agent sees:\n +(.+?) {2,}(\S+@\S+)',b).groups()
pp,pf=start(['psql',url]);w=until(pf,rb'shop=[>#] ?$');steps.append({'terminal':'psql','typed':'psql '+url,'output':w})
for q in ['SELECT full_name, status, total\nFROM orders JOIN customers c\n  ON c.id = customer_id\nORDER BY orders.id LIMIT 3;',"SELECT full_name, city FROM customers\nWHERE email = '%s';"%fake[1],'DELETE FROM customers;']:
    os.write(pf,(q+'\n').encode());o=until(pf,rb'(rows?\)|ERROR.*)\s+[\s\S]*shop=[>#] ?$');steps.append({'terminal':'psql','typed':q,'output':o})
os.kill(pp,signal.SIGTERM);os.kill(sp,signal.SIGINT);time.sleep(1)
json.dump({'fake':fake,'steps':steps},open(dest,'w'),indent=1,ensure_ascii=False)
for s in steps:print('###',s['terminal'],repr(s['typed']));print(s['output'])
