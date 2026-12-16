-- 仅用于全新、私有的合成 SQLite 测试源。无真实连接、凭据或用户数据。
INSERT INTO db_connections(id,name,type,host,port,database,username,password,connection_type,source_system_code)
VALUES (1,'Fixture external','external','-',0,'-','-','','source','MINIAPP_ZHHL');
INSERT INTO users(id,username,password,display_name,role) VALUES
  (1,'admin','','C196 Admin','admin'),
  (2,'fixture-view','','C196 Viewer','viewer'),
  (3,'fixture-contact','','C196 Contact','user'),
  (19,'fixture-dev','','C196 Developer','user');
INSERT INTO issues(id,title,type,requester_dept,requester_name,created_by,created_by_name)
VALUES(1,'C196','fixture','Fixture','Fixture',1,'C196 Admin');
